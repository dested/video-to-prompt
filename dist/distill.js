import { decodeMono, SAMPLE_RATE } from './audio.js';
import { mixDown } from './channels.js';
import { dropUnheard } from './unheard.js';
import { CancelledError, isCancelled } from './cancel.js';
import { containerFor, contentTypeFor } from './container.js';
import { mmss, pad2, recDirName } from './format.js';
import { extractFrames } from './frames.js';
import { makeGrids } from './grids.js';
import { probeClip } from './probe.js';
import { speakerStats } from './speakers.js';
import { buildManifestTxt, buildRecordingJson, buildReport, buildTranscriptTxt, sheetFile, } from './report.js';
import { slugify } from './slug.js';
/**
 * The pipeline, end to end: already-recorded clips in, a complete walkthrough
 * file set out — deduped keyframes, 3×3 contact sheets, a transcript (when a
 * transcriber is plugged in), report.md and MANIFEST.txt. What happens to the
 * files afterwards — upload, zip, hand to an agent directly — is the caller's
 * business; every path is walkthrough-relative so the set moves as one folder.
 *
 * One clip at a time, on purpose: a phone has a few hundred MB of headroom and
 * a decoded minute of audio is ~2 MB of Float32 before the frames are counted.
 */
/** Mirrors timeline.ts: a take with no measured duration still occupies a second of the clock. */
const MIN_SPAN_MS = 1000;
/** "03 · 0:05", plus how long it lasted when the state didn't stick. Times are the report's (walkthrough) clock. */
export function tileLabel(frame, axisStart) {
    const held = frame.transient && frame.held !== undefined
        ? ` · gone after ${(frame.held / 1000).toFixed(1)} s`
        : '';
    const detail = frame.detail ? ` · on ${pad2(frame.detail.of)}` : '';
    return `${pad2(frame.index)} · ${mmss(axisStart + frame.t)}${detail}${held}`;
}
/** The browser's media: WebCodecs or `<video>` seeking, canvas, OfflineAudioContext. */
export function browserPlatform(opts = {}) {
    return {
        describe: (clip) => ({
            name: clip.file.name,
            type: clip.file.type,
            lastModified: clip.file.lastModified,
            ...(clip.crop ? { crop: clip.crop } : {}),
        }),
        // A picker UI already paid for the probe on iOS; the poster is for a picker screen, and nothing here shows one.
        probe: async (clip, signal) => clip.probe ?? probeClip(clip.file, { poster: false, signal }),
        decodeAudio: (clip, signal) => decodeMono(clip.file, { signal }),
        extractFrames: (clip, durationMs, extract) => extractFrames(clip.file, durationMs, { ...extract, engine: opts.frameEngine }),
        makeGrids: (frames, grid) => makeGrids(frames, grid),
        video: (clip) => ((opts.includeVideo ?? true) ? clip.file : undefined),
        audioFirst: true,
    };
}
export async function distill(clips, opts) {
    return distillWith(clips, browserPlatform(opts), opts);
}
/** `distill` over any platform's clips: the browser's files, or paths an ffmpeg platform reads. */
export async function distillWith(clips, platform, opts) {
    if (!clips.length)
        throw new Error('pick a clip first');
    const count = clips.length;
    const now = Date.now();
    const stop = () => {
        if (opts.signal?.aborted)
            throw new CancelledError();
    };
    /** Cancellation travels as an error like any other; it is the one nothing may swallow. */
    const cancelled = (error) => isCancelled(error, opts.signal);
    /** Local progress within one clip, scaled onto the whole run. -1 stays -1. */
    const report = (stage, clipIdx, local, detail) => {
        const pct = local < 0 ? -1 : (clipIdx + Math.min(1, Math.max(0, local))) / count;
        opts.onProgress?.({ stage, pct, detail });
    };
    const text = (path, body) => {
        const contentType = contentTypeFor(path);
        return { path, blob: new Blob([body], { type: contentType }), contentType };
    };
    // Phones name clips unhelpfully but stamp them honestly, so recording order is
    // the file's own mtime. Clips that carry none keep the order they were picked in.
    const ordered = clips
        .map((clip, position) => {
        const facts = platform.describe(clip);
        return {
            clip,
            facts,
            crop: facts.crop,
            position,
            at: Number.isFinite(facts.lastModified) ? facts.lastModified : 0,
        };
    })
        .sort((a, b) => a.at - b.at || a.position - b.position);
    const session = {
        id: crypto.randomUUID(),
        name: opts.title,
        slug: slugify(opts.title),
        createdAt: now,
        updatedAt: now,
        origin: '',
        recCount: clips.length,
    };
    const takes = [];
    const files = [];
    let transcribed = false;
    let polished = false;
    /** Where this take starts on the walkthrough's one clock: takes lay end to end, as in timeline.ts. */
    let axisStart = 0;
    for (const [i, entry] of ordered.entries()) {
        stop();
        const facts = entry.facts;
        const index = i + 1;
        const dir = recDirName(index);
        const label = count > 1 ? `clip ${index} of ${count}` : facts.name;
        // Reading a clip is the most expensive thing that happens before any real
        // work does — a minute per clip on an iPhone, because readying a blob-URL
        // video there is slow. A picker UI already paid it, so when it hands its
        // probe over the pipeline takes it rather than decoding the file twice.
        report('probe', i, -1, label);
        const probe = await platform.probe(entry.clip, opts.signal);
        const wantFrames = probe.hasVideo && (opts.keyframes ?? true);
        // Audio first, frames second, and in the browser the order is load-bearing
        // (a platform with memory to spare says `audioFirst: false` and may start
        // reading frames while the words are still coming). Decoding the
        // audio pulls the whole file in as an ArrayBuffer and then holds a Float32
        // channel of it — a spike measured in hundreds of MB on a long clip. Six
        // hundred JPEG blobs are a comparable pile. Overlapping the two is what kills
        // the tab, so the spike is taken and released before a single frame exists.
        let transcript = [];
        let heardLabel;
        let heardSpeakers;
        let requestId;
        if (opts.transcriber) {
            report('audio', i, -1, label);
            const wanted = opts.transcriber.channels;
            let channels = null;
            if (wanted && !platform.decodeChannels) {
                throw new Error(`the transcriber wants ${wanted} channels apart, and this platform can only hand over the mix`);
            }
            if (wanted)
                channels = (await platform.decodeChannels?.(entry.clip, wanted, opts.signal)) ?? null;
            let audio = channels
                ? mixDown(channels)
                : wanted
                    ? null
                    : await platform.decodeAudio(entry.clip, opts.signal);
            if (audio) {
                report('transcribe', i, 0, label);
                const hash = await platform.hash?.(entry.clip, opts.signal);
                const heard = await opts.transcriber.run(audio, {
                    sampleRate: SAMPLE_RATE,
                    signal: opts.signal,
                    onProgress: (fraction) => report('transcribe', i, fraction, label),
                    clip: { name: facts.name, index, ...(hash ? { hash } : {}) },
                    ...(channels ? { channels } : {}),
                });
                if (heard) {
                    transcribed = true;
                    // Whatever the engine, a line is checked against the audio it claims:
                    // Whisper answers silence with "Thank you.", and nobody said that.
                    transcript = dropUnheard(Array.isArray(heard) ? heard : heard.segments, audio);
                    if (!Array.isArray(heard)) {
                        heardLabel = heard.label;
                        heardSpeakers = heard.speakers;
                        requestId = heard.requestId;
                    }
                }
                // Megabytes per minute of clip; the frames below need the room.
                audio = null;
                channels = null;
            }
        }
        stop();
        let takePolished = false;
        if (transcript.length && opts.polish) {
            report('polish', i, -1, label);
            const cleaned = await opts.polish(transcript, { signal: opts.signal });
            // A cleanup pass that changes the line count would desync every timing;
            // refuse it rather than ship a transcript that disagrees with itself.
            if (cleaned && cleaned.length === transcript.length) {
                transcript = cleaned;
                takePolished = true;
                polished = true;
            }
        }
        stop();
        // Keyframes and the contact sheets drawn from them are best-effort, and they
        // are the only stage that is. A decoder that will not step through a long
        // recording — the iOS case this exists for — costs the walkthrough its
        // stills; it must not cost the walkthrough. Video, transcript and report all
        // ship regardless, and the take degrades to zero frames.
        //
        // The rollback is the whole stage at once: half a set of frames with no
        // sheets would leave report.md citing grid files nobody wrote.
        let kept = [];
        let sampled = 0;
        let sampling;
        const framesMark = files.length;
        try {
            let frames = [];
            let frameBlobs = new Map();
            if (wantFrames) {
                const total = mmss(probe.durationMs);
                report('frames', i, 0, `0:00 of ${total}`);
                const extracted = await platform.extractFrames(entry.clip, probe.durationMs, {
                    signal: opts.signal,
                    narration: transcript,
                    crop: entry.crop,
                    onProgress: (fraction) => report('frames', i, fraction, `${mmss(fraction * probe.durationMs)} of ${total}`),
                });
                frames = extracted.frames;
                frameBlobs = extracted.blobs;
                sampled = extracted.sampled;
                sampling = { engine: extracted.engine, stepMs: extracted.stepMs };
            }
            stop();
            // Only frames whose JPEG exists ship, and the take carries only those — the
            // report's citations, the sheets and the counts then all describe what is
            // actually in the set.
            const gridFrames = [];
            for (const frame of frames) {
                const blob = frameBlobs.get(frame.index);
                if (!blob)
                    continue;
                files.push({ path: `${dir}/${frame.file}`, blob, contentType: contentTypeFor(frame.file) });
                kept.push(frame);
                const base = frame.detail ? frameBlobs.get(frame.detail.of) : undefined;
                gridFrames.push({
                    blob,
                    label: tileLabel(frame, axisStart),
                    change: frame.change,
                    ...(frame.detail && base ? { detail: { base, box: frame.detail.box } } : {}),
                });
            }
            // `files` owns every surviving blob now; the extractor's own map does not.
            frameBlobs = new Map();
            frames = [];
            if (gridFrames.length) {
                report('sheets', i, 0, label);
                // Nine at a time in frame order — exactly how report.ts maps a frame to its sheet.
                for (const [n, sheet] of (await platform.makeGrids(gridFrames, { width: opts.sheetWidth })).entries()) {
                    const path = sheetFile(n + 1, `${dir}/`);
                    files.push({ path, blob: sheet, contentType: contentTypeFor(path) });
                }
                // The sheets are drawn; these were only ever the source pixels.
                gridFrames.length = 0;
            }
        }
        catch (error) {
            if (cancelled(error))
                throw error;
            files.length = framesMark;
            kept = [];
            sampled = 0;
            sampling = undefined;
            report('frames', i, 1, 'keyframes unavailable — shipping video + transcript');
        }
        stop();
        const container = containerFor(facts.type, probe.hasVideo);
        const startedAt = entry.at ? (facts.stampedAtEnd ? entry.at - probe.durationMs : entry.at) : now;
        // Voices as the lines that survived carry them, with whatever the engine knew about each.
        const speakers = speakerStats(transcript, heardSpeakers);
        const take = {
            id: crypto.randomUUID(),
            sessionId: session.id,
            index,
            createdAt: startedAt,
            state: 'done',
            mime: facts.type,
            chunks: 0,
            meta: {
                startedAt,
                durationMs: probe.durationMs,
                sampled,
                ...(sampling ? { sampling } : {}),
                ...(sampling && entry.crop ? { crop: entry.crop } : {}),
                frames: kept,
                transcript,
                ...(transcript.length && opts.transcriber ? { transcriber: opts.transcriber.id } : {}),
                ...(transcript.length && (heardLabel ?? opts.transcriber?.label)
                    ? { transcriberLabel: heardLabel ?? opts.transcriber?.label }
                    : {}),
                ...(transcript.length && requestId ? { transcriberRequestId: requestId } : {}),
                ...(speakers.length ? { speakers } : {}),
                ...(takePolished ? { polished: true } : {}),
                events: [],
                videoFile: container.videoFile,
            },
        };
        takes.push(take);
        // Both are written even when the take has neither frames nor words — a
        // reader of the format counts on them existing.
        files.push(text(`${dir}/transcript.txt`, buildTranscriptTxt(take.meta)));
        files.push(text(`${dir}/recording.json`, buildRecordingJson(session, take, opts.report?.url)));
        const video = platform.video?.(entry.clip);
        if (video) {
            files.push({
                path: `${dir}/${container.videoFile}`,
                blob: video,
                contentType: container.contentType,
            });
        }
        axisStart += Math.max(probe.durationMs, MIN_SPAN_MS);
    }
    stop();
    // The summaries describe the whole set, so they go last — written from the
    // takes as shipped, not as recorded.
    opts.onProgress?.({ stage: 'build', pct: -1 });
    const reportMd = buildReport(session, takes, opts.report);
    const manifest = buildManifestTxt(session, takes, opts.report);
    files.push(text('report.md', reportMd));
    files.push(text('MANIFEST.txt', manifest));
    return {
        session,
        takes,
        files,
        report: reportMd,
        manifest,
        frameCount: takes.reduce((n, t) => n + t.meta.frames.length, 0),
        lineCount: takes.reduce((n, t) => n + t.meta.transcript.length, 0),
        durationMs: takes.reduce((n, t) => n + t.meta.durationMs, 0),
        transcribed,
        polished,
        order: ordered.map((entry) => entry.position),
    };
}
