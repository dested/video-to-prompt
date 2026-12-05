import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync, } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { deepgramParams, deepgramTranscriber, } from '../deepgram.js';
import { distillWith } from '../distill.js';
import { mmss, recDirName } from '../format.js';
import { readRecordingJson } from '../read.js';
import { buildManifestTxt, buildRecordingJson, buildReport, buildTranscriptTxt, } from '../report.js';
import { nameSpeakers } from '../speakers.js';
import { readCached, transcriptKey, writeCached } from './cache.js';
import { requireDeepgramKey } from './env.js';
import { UsageError, VtpError } from './errors.js';
import { encodeFlac } from './ffmpeg.js';
import { enforceOffline } from './offline/guard.js';
import { LOCAL_TRANSCRIBER_ID, localTranscriber, NOT_SEPARATED, } from './offline/transcriber.js';
import { nodePlatform } from './platform.js';
/** A folder this tool wrote: it may be replaced. */
function isOurs(dir) {
    return existsSync(join(dir, 'MANIFEST.txt')) && existsSync(join(dir, 'report.md'));
}
export function prepareOut(out) {
    if (existsSync(out)) {
        if (!statSync(out).isDirectory())
            throw new UsageError(`--out ${out} is a file`, 'pass a folder path');
        const entries = readdirSync(out);
        if (entries.length && !isOurs(out)) {
            throw new UsageError(`--out ${out} isn't empty and isn't a video-to-prompt folder`, 'pass --out to a new or empty folder (a previous vtp output there is replaced)');
        }
        // Only what this tool writes; anything else someone left there stays.
        for (const name of entries) {
            if (/^rec-\d+$/.test(name) || name === 'report.md' || name === 'MANIFEST.txt') {
                rmSync(join(out, name), { recursive: true, force: true });
            }
        }
    }
    mkdirSync(out, { recursive: true });
}
export async function writeOutput(out, result) {
    for (const file of result.files) {
        const path = join(out, ...file.path.split('/'));
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, new Uint8Array(await file.blob.arrayBuffer()));
    }
}
export function placeVideo(source, dest, mode) {
    if (mode === 'none')
        return;
    mkdirSync(dirname(dest), { recursive: true });
    if (existsSync(dest) || isLink(dest))
        unlinkSync(dest);
    if (mode === 'copy') {
        copyFileSync(source, dest);
        return;
    }
    try {
        symlinkSync(resolve(source), dest);
    }
    catch {
        // No symlinks here (a Windows drive without the privilege): a copy keeps the folder whole.
        copyFileSync(source, dest);
    }
}
function isLink(path) {
    try {
        return lstatSync(path).isSymbolicLink();
    }
    catch {
        return false;
    }
}
/**
 * The report's voice for a recording of anything: a call, a walkthrough, a
 * voice memo. Shared by a fresh run and `rebuildFolder`, so a rebuild reads
 * the same.
 */
export function vtpReportOptions(takes, videoMode = 'link', sources = []) {
    const picture = takes.some((r) => r.meta.frames.length || r.meta.sampled);
    const voices = Math.max(0, ...takes.map((r) => r.meta.speakers?.length ?? 0));
    const said = takes.some((r) => r.meta.transcript.length);
    // Offline without a diarizer: one voice or five, nobody counted them.
    const unseparated = !takes.some((r) => r.meta.speakers?.length) &&
        takes.some((r) => r.meta.transcriber === LOCAL_TRANSCRIBER_ID);
    const intro = !said
        ? picture
            ? 'A screen recording with no speech in it.'
            : 'An audio recording.'
        : unseparated
            ? `${picture ? 'A video with speech' : 'An audio recording'}, transcribed on this machine; ${NOT_SEPARATED}.`
            : voices >= 2
                ? picture
                    ? `A screen recording of a conversation: ${voices} voices, transcribed with who said what, beside keyframes of what was on screen.`
                    : `An audio recording of a conversation: ${voices} voices, transcribed with who said what.`
                : picture
                    ? 'A narrated screen recording: one voice talking over what was on screen.'
                    : 'An audio recording: one voice, transcribed.';
    return {
        source: 'vtp (video-to-prompt)',
        intro,
        pathsHint: 'relative to the folder this report is in',
        speakerHint: 'Name them with `vtp name <this folder> 1=Name 2=Name`: it rewrites this report, the transcripts and recording.json without transcribing again.',
        ...(videoMode === 'none'
            ? { videoPath: (part) => sources[part - 1] || `${recDirName(part)}/(not copied)` }
            : {}),
    };
}
/** Offline mode has no two-channel transcriber yet: said once, the same everywhere. */
export function channelsOfflineError() {
    return new VtpError('--channels works with Deepgram only; offline mode transcribes the mix', 'drop --offline to keep the channels apart, or drop --channels to transcribe offline');
}
/** The request a Deepgram answer is cached under: the query string, multichannel included. */
export function deepgramRequest(opts) {
    return deepgramParams({ ...opts.deepgram, multichannel: Boolean(opts.channels) }).toString();
}
/**
 * Deepgram for files on disk: FLAC on the wire, answers cached by content hash
 * and request, the channels kept apart when `channels` says what they hold.
 */
export function fileDeepgramTranscriber(opts, onHeard) {
    const apiKey = opts.deepgram?.apiKey ?? requireDeepgramKey().key;
    const request = deepgramRequest(opts);
    const useCache = opts.cache ?? true;
    return deepgramTranscriber({
        ...opts.deepgram,
        apiKey,
        ...(opts.channels ? { channels: opts.channels } : {}),
        encode: async (audio, _rate, channels) => ({
            body: new Blob([new Uint8Array(await encodeFlac(audio, opts.signal, channels))], {
                type: 'audio/flac',
            }),
            contentType: 'audio/flac',
        }),
        cached: async (hash) => (useCache && hash ? readCached(transcriptKey(hash, request)) : null),
        onResponse: (raw, hash) => {
            if (hash)
                writeCached(transcriptKey(hash, request), raw);
        },
        onHeard: (h, clip) => {
            if (clip)
                onHeard?.(h, clip.index);
        },
    });
}
/** Recordings in, the folder out. */
export async function distillFiles(paths, opts) {
    const started = Date.now();
    if (!paths.length)
        throw new UsageError('no recording given', 'vtp <file...> (see vtp --help)');
    for (const path of paths) {
        if (!existsSync(path) || !statSync(path).isFile()) {
            throw new UsageError(`no such file: ${path}`, 'check the path; quote it if it has spaces');
        }
    }
    const out = resolve(opts.out);
    const videoMode = opts.video ?? 'link';
    const transcribe = opts.transcribe ?? true;
    const frames = opts.frames ?? true;
    const clips = paths.map((path) => ({
        path: resolve(path),
        ...(opts.crop ? { crop: opts.crop } : {}),
    }));
    const title = opts.title?.trim() || basename(paths[0] ?? 'recording', extname(paths[0] ?? ''));
    const offline = Boolean(opts.offline);
    if (offline && opts.channels && transcribe)
        throw channelsOfflineError();
    // Offline with no transcriber handed in: one of our own, stopped when this call ends.
    const own = transcribe && offline && !opts.transcriber
        ? localTranscriber({
            ...(typeof opts.offline === 'object' ? opts.offline : {}),
            cache: opts.cache ?? true,
        })
        : undefined;
    const release = offline ? enforceOffline() : null;
    try {
        return await distillWithin(opts, {
            out,
            videoMode,
            transcribe,
            frames,
            clips,
            title,
            started,
            offline,
            given: opts.transcriber ?? own,
        });
    }
    finally {
        await own?.close();
        release?.();
    }
}
async function distillWithin(opts, { out, videoMode, transcribe, frames, clips, title, started, offline, given }) {
    const heard = new Map();
    let transcriber;
    if (transcribe && given) {
        transcriber = given;
    }
    else if (transcribe && !offline) {
        transcriber = fileDeepgramTranscriber(opts, (h, index) => heard.set(index, h));
    }
    const heardOf = (index) => {
        const h = heard.get(index);
        if (h)
            return { fromCache: h.fromCache, billedMs: h.billedMs };
        return transcriber?.heard?.(index);
    };
    prepareOut(out);
    const platform = nodePlatform({
        frames,
        prefetchHash: transcribe && (opts.cache ?? true),
        signal: opts.signal,
        onActivity: (a) => opts.onProgress?.(a),
    });
    const result = await distillWith(clips, platform, {
        title,
        ...(transcriber ? { transcriber } : {}),
        keyframes: frames,
        ...(opts.sheetWidth ? { sheetWidth: opts.sheetWidth } : {}),
        signal: opts.signal,
        onProgress: (stage) => opts.onProgress?.({ kind: 'stage', stage }),
    });
    // The report is written again with this tool's voice, which depends on what was found (voices, a picture).
    const sources = result.order.map((i) => clips[i]?.path ?? '');
    const reportOpts = vtpReportOptions(result.takes, videoMode, sources);
    const report = buildReport(result.session, result.takes, reportOpts);
    const manifest = buildManifestTxt(result.session, result.takes, reportOpts);
    const files = result.files.map((f) => f.path === 'report.md'
        ? { ...f, blob: new Blob([report], { type: f.contentType }) }
        : f.path === 'MANIFEST.txt'
            ? { ...f, blob: new Blob([manifest], { type: f.contentType }) }
            : f);
    await writeOutput(out, { ...result, files });
    result.takes.forEach((take, i) => {
        const source = sources[i];
        if (source)
            placeVideo(source, join(out, recDirName(take.index), take.meta.videoFile), videoMode);
    });
    const takes = result.takes.map((take, i) => {
        const h = heardOf(take.index);
        return {
            part: take.index,
            source: sources[i] ?? '',
            dir: join(out, recDirName(take.index)),
            durationMs: take.meta.durationMs,
            frames: take.meta.frames.length,
            lines: take.meta.transcript.length,
            speakers: take.meta.speakers ?? [],
            ...(take.meta.transcriberLabel ? { transcriber: take.meta.transcriberLabel } : {}),
            ...(take.meta.transcriberRequestId ? { requestId: take.meta.transcriberRequestId } : {}),
            billedMs: h && !h.fromCache ? (h.billedMs ?? 0) : 0,
            fromCache: Boolean(h?.fromCache),
            ...(h?.languages?.length ? { languages: h.languages } : {}),
            ...(h?.speakersSeparated !== undefined ? { speakersSeparated: h.speakersSeparated } : {}),
        };
    });
    const billedMs = takes.reduce((n, t) => n + t.billedMs, 0);
    const engine = takes.find((t) => t.transcriber)?.transcriber;
    return {
        ok: true,
        out,
        report: join(out, 'report.md'),
        manifest: join(out, 'MANIFEST.txt'),
        title,
        durationMs: result.durationMs,
        duration: mmss(result.durationMs),
        frames: result.frameCount,
        lines: result.lineCount,
        speakers: Math.max(0, ...takes.map((t) => t.speakers.length)),
        ...(engine ? { transcriber: engine } : {}),
        requestIds: takes.flatMap((t) => (t.requestId ? [t.requestId] : [])),
        billedMinutes: Math.round((billedMs / 60000) * 100) / 100,
        fromCache: takes.some((t) => t.fromCache) && billedMs === 0,
        offline,
        takes,
        wallMs: Date.now() - started,
    };
}
/** Parse `1=Sal`, `rec-02:1=Sal`, `2:1=Sal`. */
export function parseSpeakerNames(args) {
    return args.map((arg) => {
        const m = /^(?:(?:rec-)?(\d+):)?(\d+)=(.*)$/.exec(arg.trim());
        if (!m?.[2]) {
            throw new UsageError(`can't read "${arg}" as a name`, 'write N=Name (1=Sal), or rec-02:1=Sal for one part');
        }
        return { ...(m[1] ? { part: Number(m[1]) } : {}), id: Number(m[2]), name: m[3] ?? '' };
    });
}
/**
 * Re-read a folder's recording.json files and write the report, MANIFEST,
 * transcripts and recording.json again: after naming voices, or after a
 * newer version of this library. Never transcribes and never touches frames.
 */
export function rebuildFolder(dir, names = []) {
    const out = resolve(dir);
    if (!existsSync(out) || !statSync(out).isDirectory()) {
        throw new UsageError(`no such folder: ${out}`, 'pass the folder vtp wrote (the one with report.md)');
    }
    const parts = readdirSync(out)
        .filter((name) => /^rec-\d+$/.test(name) && existsSync(join(out, name, 'recording.json')))
        .sort();
    if (!parts.length) {
        throw new UsageError(`${out} has no rec-NN/recording.json`, 'pass the folder vtp wrote (the one with report.md)');
    }
    let session;
    let url;
    const takes = [];
    for (const part of parts) {
        const read = readRecordingJson(readFileSync(join(out, part, 'recording.json'), 'utf8'));
        if (!read)
            throw new VtpError(`${join(out, part, 'recording.json')} isn't a recording.json this tool can read`);
        session ??= read.session;
        url ??= read.url;
        takes.push(read.recording);
    }
    if (!session)
        throw new VtpError(`${out} has no readable takes`);
    session.recCount = takes.length;
    // Every name must land on a voice that exists: a typo naming nobody is refused, not ignored.
    const missing = [];
    for (const n of names) {
        const targets = n.part === undefined ? takes : takes.filter((t) => t.index === n.part);
        if (!targets.length)
            missing.push(`part ${n.part}`);
        else if (!targets.some((t) => (t.meta.speakers ?? []).some((s) => s.id === n.id))) {
            missing.push(n.part === undefined ? `S${n.id}` : `S${n.id} in part ${n.part}`);
        }
    }
    if (missing.length) {
        const have = takes
            .map((t) => `part ${t.index}: ${(t.meta.speakers ?? []).map((s) => `S${s.id}`).join(', ') || 'no voices'}`)
            .join('; ');
        throw new UsageError(`no such voice: ${missing.join(', ')}`, `the voices are ${have}`);
    }
    for (const take of takes) {
        const mine = names.filter((n) => n.part === undefined || n.part === take.index);
        if (!mine.length || !take.meta.speakers)
            continue;
        take.meta.speakers = nameSpeakers(take.meta.speakers, Object.fromEntries(mine.map((n) => [n.id, n.name]))).speakers;
    }
    const sources = takes.map((t) => {
        const link = join(out, recDirName(t.index), t.meta.videoFile);
        return existsSync(link) ? link : '';
    });
    const videoMode = sources.every(Boolean) ? 'link' : 'none';
    const opts = vtpReportOptions(takes, videoMode, sources);
    for (const take of takes) {
        const dirOf = join(out, recDirName(take.index));
        writeFileSync(join(dirOf, 'recording.json'), buildRecordingJson(session, take, url));
        writeFileSync(join(dirOf, 'transcript.txt'), buildTranscriptTxt(take.meta));
    }
    writeFileSync(join(out, 'report.md'), buildReport(session, takes, opts));
    writeFileSync(join(out, 'MANIFEST.txt'), buildManifestTxt(session, takes, opts));
    return {
        ok: true,
        out,
        report: join(out, 'report.md'),
        takes: takes.map((t) => ({ part: t.index, speakers: t.meta.speakers ?? [] })),
    };
}
