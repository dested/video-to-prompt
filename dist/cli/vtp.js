#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { parseChannels } from '../channels.js';
import { DEEPGRAM_MODEL, mintDeepgramToken } from '../deepgram.js';
import { mmss } from '../format.js';
import { cacheDir } from '../node/cache.js';
import { canvasReady } from '../node/canvas.js';
import { distillContinuous, pieceStem } from '../node/continuous.js';
import { channelsOfflineError, distillFiles, parseSpeakerNames, rebuildFolder, } from '../node/distill.js';
import { findDeepgramKey, KEY_HINT, PACKAGE_ROOT, requireDeepgramKey } from '../node/env.js';
import { MissingDependencyError, MissingKeyError, OfflineViolationError, UsageError, VtpError, } from '../node/errors.js';
import { ffmpegVersion } from '../node/ffmpeg.js';
import { DEFAULT_WHISPER_MODEL, isWhisperModel, offlineDir, WHISPER_CPP_VERSION, WHISPER_MODELS, } from '../node/offline/catalog.js';
import { enforceOffline } from '../node/offline/guard.js';
import { offlineSetup } from '../node/offline/setup.js';
import { warmPiece } from '../node/pieces.js';
import { offlineChecks, offlinePreflight } from '../node/offline/status.js';
import { localTranscriber, NOT_SEPARATED, whisperLanguage, } from '../node/offline/transcriber.js';
import { slugify } from '../slug.js';
/**
 * vtp — any recording in (a call, a walkthrough, a voice memo, a screen
 * capture), a video-to-prompt/2 folder out: report.md, speaker-labelled
 * transcript, keyframes and contact sheets, ready for a model to read.
 *
 * stdout carries the result (one JSON object with --json); stderr carries
 * progress. Exit codes: 0 done, 1 failed, 2 bad usage, 3 something missing
 * (ffmpeg, @napi-rs/canvas, the Deepgram key), 130 interrupted.
 */
const EXIT = { ok: 0, failed: 1, usage: 2, missing: 3, interrupted: 130 };
const VERSION = (() => {
    try {
        const pkg = z
            .object({ version: z.string() })
            .safeParse(JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8')));
        return pkg.success ? pkg.data.version : 'unknown';
    }
    catch {
        return 'unknown';
    }
})();
const HELP = {
    main: `vtp ${VERSION} — a recording in, an agent-ready folder out

usage:
  vtp <file...> [options]          distill one recording, or several takes on one clock
  vtp <file...> --each [options]   distill each file on its own (a batch; one folder per file)
  vtp <piece...> --continuous      pieces of one recording, laid end to end as one take
  vtp warm <piece> [options]       do a piece's work now (transcript, keyframes) for a later
                                   --continuous run; writes no folder
  vtp name <folder> N=Name...      name the voices (1=Sal 2=Steven; rec-02:1=Sal for one part)
  vtp report <folder>              rewrite report.md, MANIFEST and transcripts from recording.json
  vtp doctor [--offline]           check ffmpeg, @napi-rs/canvas, the Deepgram key, offline mode
  vtp offline setup                build the local engine and download its models (offline mode)
  vtp token [--ttl 60]             mint a short-lived Deepgram token (for a browser distill)
  vtp <command> --help             options for one command

Reads anything ffmpeg reads: mp4 mov mkv webm m4a wav mp3 flac ogg. Audio-only
files get a transcript and a report, no frames.

options:
  -o, --out <dir>        where to write (default: ./<title>-vtp, or $VTP_OUT_DIR/<title>)
  -t, --title <text>     the report's title (default: the first file's name)
      --terms <a,b,...>  names and jargon to listen for: people, products, places (repeatable)
      --lang <tag>       spoken language, BCP-47 (default en; "multi" for mixed languages;
                         offline default auto: Whisper detects it)
      --model <name>     Deepgram model (default ${DEEPGRAM_MODEL}); offline, the Whisper model
                         (${Object.keys(WHISPER_MODELS).join(', ')}; default ${DEFAULT_WHISPER_MODEL})
      --offline          nothing leaves this machine: Whisper on the local GPU, see below
      --no-speakers      offline: don't tell voices apart (skips the local diarizer)
      --channels <spec>  what each audio channel holds, left first: a name (one known voice)
                         or * (anyone: voices told apart), e.g. "Sal,*" for mic left, call
                         right. Words a named channel's mic caught from another channel
                         (bleed) are dropped. Deepgram only; the file must have exactly
                         that many channels
      --continuous       the files are consecutive pieces of one recording (in the order
                         given): one take, one clock, one cast of voices. Pieces warmed
                         with \`vtp warm\` cost nothing again. --video copy joins the video
                         (stream copy); otherwise the report points at the pieces
      --no-frames        words only: no keyframes or contact sheets (transcript-only)
      --no-transcribe    frames only: no transcription at all
      --no-cache         transcribe again even when this file was heard before (bills again)
      --each             every file is its own recording, in its own folder under --out
                         (default: the current folder); one engine load for the whole batch
      --skip-existing    with --each: skip a file whose folder already has a report.md
      --video <mode>     link (default: symlink the source in), copy, or none
      --crop <x,y,w,h>   read only this part of the picture, as fractions (0,0,0.8,1)
      --sheet-width <px> contact sheet width (default 2000; 2576 for API readers)
      --share-audio      let Deepgram use the audio to improve its models (off by default)
      --json             print one JSON result object on stdout
  -q, --quiet            no progress on stderr
  -h, --help             this text
  -v, --version          the version

The Deepgram key comes from DEEPGRAM_API_KEY, else ${join(PACKAGE_ROOT, '.env')}.
Transcripts are cached by content hash in ${cacheDir()}: a re-run with the same
options never bills twice.

offline mode (--offline, or VTP_OFFLINE=1 in the environment):
  Whisper ${DEFAULT_WHISPER_MODEL} runs in whisper.cpp on this machine's NVIDIA GPU (Silero VAD in
  front of it), and a local diarizer (pyannote 3.0 + WeSpeaker, CPU) tells voices
  apart. No network call of any kind: no Deepgram, no telemetry, no model download.
  Anything that tries is refused and the run fails. Set it up once (this step does
  download): vtp offline setup. Check it: vtp doctor --offline.
  Engine and models live in ${offlineDir()} (VTP_OFFLINE_DIR moves it;
  VTP_WHISPER_SERVER points at a whisper-server you built yourself).
  With --each, --json prints one JSON line per file as it finishes.

examples:
  vtp call.mp4 --terms "Steven,DaySmart,LUCY" --json
  vtp part1.webm part2.webm -o ./bug-report
  vtp memo.m4a --no-frames
  vtp name ./call-vtp 1=Sal 2=Steven
  vtp meeting.mka --channels "Sal,*" --json
  vtp warm standup.p001.mkv --channels "Sal,*" --json      (as each piece closes)
  vtp standup.p0*.mkv --continuous --channels "Sal,*" -t "Standup" -o ./standup --json
  vtp --offline --each ~/videos/*.mp4 -o ./archive --skip-existing --json
`,
    warm: `vtp warm <piece> [options]

Do every bit of one piece's work now (transcription, keyframes, a voiceprint
of each voice) and keep it in the piece cache, so a later
\`vtp <pieces...> --continuous\` run over the same file with the same options
costs ~nothing for it: no Deepgram call, no decoding. Writes no folder.
Idempotent: a warmed piece answers at once with "already": true.

Takes the main command's options and ignores the ones that only shape the
folder (-o, -t, --video, --sheet-width, --continuous), so a recorder can pass
the final run's options unchanged. What must match the final run: --channels,
--terms, --lang, --model, --offline, --no-speakers, --no-frames,
--no-transcribe, --crop, --share-audio.

prints (--json): {"ok":true,"piece","key","already","durationMs","lines",
"frames","speakers","billedMinutes","prints","wallMs"}; errors as every
command: {"ok":false,"error","hint","exitCode"}.

example: vtp warm ./rec/standup.p003.mkv --channels "Sal,*" --terms "LUCY" --json
`,
    name: `vtp name <folder> N=Name...

Give the numbered voices names, then rewrite report.md, MANIFEST.txt, each
part's transcript.txt and recording.json. Never transcribes again.

  N=Name          that voice in every part (S1 is who spoke most)
  rec-02:N=Name   that voice in part 2 only (voices are numbered per part)
  N=              take a name away

options: --json, -q/--quiet, -h/--help

example: vtp name ./call-vtp 1=Sal 2=Steven 3="Tony B"
`,
    report: `vtp report <folder>

Rewrite report.md, MANIFEST.txt, transcripts and recording.json from the
folder's recording.json files (after a library update, or a hand edit).

options: --json, -q/--quiet, -h/--help
`,
    doctor: `vtp doctor [--offline]

Checks ffmpeg and ffprobe, @napi-rs/canvas, the Deepgram key (fingerprint
only), the cache folder, and offline mode (GPU, engine, model, VAD, diarizer).
Never loads a model or touches the network.

Exit 0 when a full run would work, 3 otherwise. With --offline, exit 0 when an
offline run would work (the Deepgram key doesn't count).

options: --offline, --model <whisper model> (with --offline), --json, -h/--help
`,
    offline: `vtp offline setup [--model ${DEFAULT_WHISPER_MODEL}] [--no-speakers]

Make offline mode ready: build whisper.cpp ${WHISPER_CPP_VERSION} with CUDA, download the
Whisper model, Silero VAD and the diarizer's two models (each checked against
its sha256), then load the model once on the GPU to prove it. Idempotent: run
it again and only what's missing is fetched. This is the only offline step that
uses the network.

Needs: an NVIDIA GPU, and to build the engine the CUDA toolkit (nvcc, cuBLAS)
and cmake. Or build whisper.cpp yourself (-DGGML_CUDA=1) and set
VTP_WHISPER_SERVER to its whisper-server; setup then only downloads models.

  vtp offline            same as vtp doctor --offline

options: --model <${Object.keys(WHISPER_MODELS).join('|')}>, --no-speakers, --json, -q/--quiet, -h/--help
`,
    token: `vtp token [--ttl <seconds>]

Mint a short-lived Deepgram token (POST /v1/auth/grant) with this machine's
key, for testing a browser distill. Prints {"token","expiresIn"}. In an app,
call mintDeepgramToken() from @dested/video-to-prompt/node on your server.

options: --ttl <1..3600> (default 60), --json, -h/--help
`,
};
// ── args ─────────────────────────────────────────────────────────────────
const fraction = z.number().min(0).max(1);
const cropSchema = z
    .string()
    .transform((s) => s.split(',').map((p) => Number(p.trim())))
    .pipe(z.tuple([fraction, fraction, fraction, fraction]))
    .transform(([x, y, w, h]) => ({ x, y, w, h }))
    .refine((c) => c.w > 0 && c.h > 0 && c.x + c.w <= 1.0001 && c.y + c.h <= 1.0001, {
    message: 'the crop must lie inside the frame (x+w ≤ 1, y+h ≤ 1)',
});
const mainSchema = z.object({
    files: z.array(z.string().min(1)).min(1, 'give at least one recording'),
    out: z.string().min(1).optional(),
    title: z.string().optional(),
    terms: z.array(z.string()).default([]),
    lang: z
        .string()
        .regex(/^(multi|auto|[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*)$/, 'a BCP-47 tag like en, en-US, es, multi, or (offline) auto')
        .optional(),
    model: z
        .string()
        .regex(/^[a-z0-9.-]+$/, 'a model name like nova-3 or large-v3')
        .optional(),
    frames: z.boolean(),
    transcribe: z.boolean(),
    cache: z.boolean(),
    offline: z.boolean(),
    speakers: z.boolean(),
    each: z.boolean(),
    skipExisting: z.boolean(),
    video: z.enum(['link', 'copy', 'none']).default('link'),
    crop: cropSchema.optional(),
    sheetWidth: z.coerce.number().int().min(600).max(2576).optional(),
    shareAudio: z.boolean(),
    channels: z
        .string()
        .transform((spec, ctx) => {
        try {
            return parseChannels(spec);
        }
        catch (error) {
            ctx.addIssue({
                code: 'custom',
                message: error instanceof Error ? error.message : String(error),
            });
            return z.NEVER;
        }
    })
        .optional(),
    continuous: z.boolean(),
});
function parse(argv) {
    return parseArgs({
        args: argv,
        allowPositionals: true,
        strict: true,
        options: {
            out: { type: 'string', short: 'o' },
            title: { type: 'string', short: 't' },
            terms: { type: 'string', multiple: true },
            lang: { type: 'string' },
            model: { type: 'string' },
            'no-frames': { type: 'boolean' },
            'no-transcribe': { type: 'boolean' },
            'no-cache': { type: 'boolean' },
            video: { type: 'string' },
            crop: { type: 'string' },
            'sheet-width': { type: 'string' },
            'share-audio': { type: 'boolean' },
            offline: { type: 'boolean' },
            'no-speakers': { type: 'boolean' },
            each: { type: 'boolean' },
            'skip-existing': { type: 'boolean' },
            channels: { type: 'string' },
            continuous: { type: 'boolean' },
            ttl: { type: 'string' },
            json: { type: 'boolean' },
            quiet: { type: 'boolean', short: 'q' },
            help: { type: 'boolean', short: 'h' },
            version: { type: 'boolean', short: 'v' },
        },
    });
}
function zodUsage(error) {
    const issue = error.issues[0];
    const field = issue?.path.join('.') ?? '';
    return new UsageError(`${field ? `--${field}: ` : ''}${issue?.message ?? 'invalid arguments'}`, 'see vtp --help');
}
// ── progress ─────────────────────────────────────────────────────────────
/** One status line on stderr: redrawn in place on a terminal, a line every few seconds otherwise. */
class Progress {
    quiet;
    engine;
    last = '';
    lastAt = 0;
    signatures = '';
    stage = '';
    tty = Boolean(process.stderr.isTTY);
    constructor(quiet, engine = 'Deepgram') {
        this.quiet = quiet;
        this.engine = engine;
    }
    note(text) {
        if (this.quiet)
            return;
        this.clear();
        process.stderr.write(`vtp: ${text}\n`);
    }
    on(event) {
        if (this.quiet)
            return;
        if (event.kind === 'probed') {
            const p = event.probe;
            const what = p.hasVideo
                ? `${p.width}×${p.height}${p.hasAudio ? ' with audio' : ', no audio'}`
                : 'audio only';
            this.note(`${event.path.split('/').pop()} · ${mmss(p.durationMs)} · ${what}`);
            return;
        }
        if (event.kind === 'piece') {
            this.note(`piece ${event.part}/${event.of} ${event.warm ? 'from the piece cache' : 'done now'} · ${event.path.split('/').pop()}`);
            return;
        }
        if (event.kind === 'signatures') {
            this.signatures = `reading picture ${Math.round((event.done * 100) / Math.max(1, event.total))}%`;
        }
        else if (event.kind === 'keyframes') {
            this.stage = `cutting keyframes ${event.done}/${event.total}`;
        }
        else if (event.kind === 'hashed') {
            return;
        }
        else {
            const s = event.stage;
            // The frames stage reports alongside the keyframe count; the count says more.
            if (s.stage === 'frames' && this.stage.startsWith('cutting keyframes'))
                return;
            const words = {
                probe: 'probing',
                audio: 'decoding audio',
                transcribe: `transcribing (${this.engine})`,
                polish: 'polishing',
                frames: 'choosing keyframes',
                sheets: 'drawing contact sheets',
                build: 'writing the report',
            };
            this.stage = `${words[s.stage] ?? s.stage}${s.detail && s.stage !== 'frames' ? ` · ${s.detail}` : ''}`;
        }
        this.draw();
    }
    draw() {
        const parts = [this.stage];
        if (this.signatures && !this.signatures.endsWith('100%'))
            parts.push(this.signatures);
        const line = parts.filter(Boolean).join(' · ');
        if (line === this.last)
            return;
        const now = Date.now();
        if (this.tty) {
            process.stderr.write(`\r\x1b[2Kvtp: ${line}`);
            this.last = line;
        }
        else if (now - this.lastAt > 5000 || !line.startsWith(this.last.split(' ')[0] ?? '')) {
            process.stderr.write(`vtp: ${line}\n`);
            this.last = line;
            this.lastAt = now;
        }
    }
    clear() {
        if (this.tty && this.last)
            process.stderr.write('\r\x1b[2K');
        this.last = '';
    }
}
/** Offline when asked on the command line or by the environment (a caller that must never leak sets VTP_OFFLINE=1). */
function offlineWanted(flag, env = process.env) {
    return flag || /^(1|true|yes)$/i.test(env.VTP_OFFLINE ?? '');
}
/** The engine's settings from the arguments, checked against the engine that will run. */
function engineSettings(args) {
    if (args.offline) {
        const model = args.model ?? DEFAULT_WHISPER_MODEL;
        if (!isWhisperModel(model)) {
            throw new UsageError(`--model ${model} isn't a Whisper model offline mode knows`, `use one of ${Object.keys(WHISPER_MODELS).join(', ')}`);
        }
        return {
            offline: true,
            local: {
                model,
                language: whisperLanguage(args.lang ?? 'auto'),
                terms: args.terms,
                speakers: args.speakers,
                cache: args.cache,
            },
        };
    }
    if (!args.speakers) {
        throw new UsageError('--no-speakers is for offline mode', 'add --offline, or drop --no-speakers');
    }
    if (args.lang === 'auto') {
        throw new UsageError('Deepgram has no "auto"', 'use --lang multi for mixed languages, or --offline');
    }
    const model = args.model ?? DEEPGRAM_MODEL;
    if (isWhisperModel(model)) {
        throw new UsageError(`--model ${model} is a Whisper model`, 'add --offline to run it locally');
    }
    return {
        offline: false,
        deepgram: {
            model,
            language: args.lang ?? 'en',
            keyterms: args.terms,
            mipOptOut: !args.shareAudio,
        },
    };
}
async function runMain(values, files, flags, signal, mode = 'main') {
    const warm = mode === 'warm';
    const parsed = mainSchema.safeParse({
        files,
        out: values.out,
        title: values.title,
        terms: (values.terms ?? [])
            .flatMap((t) => t.split(','))
            .map((t) => t.trim())
            .filter(Boolean),
        lang: values.lang,
        model: values.model,
        frames: !values['no-frames'],
        transcribe: !values['no-transcribe'],
        cache: !values['no-cache'],
        offline: offlineWanted(Boolean(values.offline)),
        speakers: !values['no-speakers'],
        each: Boolean(values.each),
        skipExisting: Boolean(values['skip-existing']),
        video: values.video,
        crop: values.crop,
        sheetWidth: values['sheet-width'],
        shareAudio: Boolean(values['share-audio']),
        channels: values.channels,
        continuous: Boolean(values.continuous),
    });
    if (!parsed.success)
        throw zodUsage(parsed.error);
    const args = parsed.data;
    if (warm && args.files.length !== 1) {
        throw new UsageError('vtp warm takes one piece', 'vtp warm <piece> [options] (one call per piece)');
    }
    if (!warm && args.continuous && args.each) {
        throw new UsageError('--continuous joins the files into one recording; --each keeps them apart', 'drop one of them');
    }
    if (args.channels && args.offline && args.transcribe)
        throw channelsOfflineError();
    if (!args.frames && !args.transcribe) {
        throw new UsageError('--no-frames and --no-transcribe leave nothing to do', 'drop one of them');
    }
    if (!warm && args.skipExisting && !args.each) {
        throw new UsageError('--skip-existing works with --each', 'add --each (one folder per file)');
    }
    if (!warm && args.each && args.title) {
        throw new UsageError("--title can't name every file of a batch", "drop --title; each folder takes its file's name");
    }
    if (args.offline && args.shareAudio) {
        throw new UsageError('--share-audio sends audio to Deepgram; offline mode never does', 'drop one of them');
    }
    const engine = engineSettings(args);
    const progress = new Progress(flags.quiet, engine.offline ? 'Whisper, offline' : 'Deepgram');
    // Offline: refuse the network from here on, and fail before reading a file when a piece is missing.
    const release = engine.offline ? enforceOffline() : null;
    let transcriber;
    try {
        if (args.transcribe && engine.offline) {
            offlinePreflight({ model: engine.local.model, speakers: engine.local.speakers });
            transcriber = localTranscriber({
                ...engine.local,
                onEngine: ({ model, gpu, loadMs }) => progress.note(gpu
                    ? `offline: Whisper ${model} loaded on the GPU (${(loadMs / 1000).toFixed(1)} s)`
                    : `offline: WARNING Whisper ${model} is running on the CPU, not the GPU; this is very slow (rebuild with \`vtp offline setup\`)`),
            });
            progress.note(`offline: nothing leaves this machine${engine.local.speakers ? '' : `; ${NOT_SEPARATED}`}`);
        }
        else if (args.transcribe) {
            const key = requireDeepgramKey();
            progress.note(`Deepgram key from ${key.source === 'env' ? 'DEEPGRAM_API_KEY' : key.source} (fp ${key.fingerprint})`);
        }
        const common = {
            transcribe: args.transcribe,
            frames: args.frames,
            cache: args.cache,
            video: args.video,
            ...(args.crop ? { crop: args.crop } : {}),
            ...(args.sheetWidth ? { sheetWidth: args.sheetWidth } : {}),
            ...(engine.offline ? { offline: engine.local } : { deepgram: engine.deepgram }),
            ...(transcriber ? { transcriber } : {}),
            ...(args.channels ? { channels: args.channels } : {}),
            signal,
            onProgress: (e) => progress.on(e),
        };
        const base = process.env.VTP_OUT_DIR;
        if (warm) {
            const result = await warmPiece(args.files[0] ?? '', common);
            progress.clear();
            process.stdout.write(flags.json
                ? `${JSON.stringify(result)}\n`
                : `${result.piece}: ${result.already ? 'already warm' : `warm (${(result.wallMs / 1000).toFixed(1)} s)`}, ${mmss(result.durationMs)}, ${result.lines} lines, ${result.frames} keyframes${result.billedMinutes ? `, ${result.billedMinutes} min billed` : ''}\n`);
            return EXIT.ok;
        }
        if (!args.each) {
            const first = args.files[0] ?? 'recording';
            const title = args.title?.trim() ||
                (args.continuous
                    ? pieceStem(first)
                    : (first.split('/').pop() ?? first).replace(/\.[^.]+$/, ''));
            const out = args.out ??
                (base
                    ? join(base, slugify(title) || 'recording')
                    : `./${slugify(title) || 'recording'}-vtp`);
            const result = args.continuous
                ? await distillContinuous(args.files, { ...common, out, title })
                : await distillFiles(args.files, { ...common, out, title });
            progress.clear();
            process.stdout.write(flags.json ? `${JSON.stringify(result)}\n` : summary(result));
            return EXIT.ok;
        }
        // A batch: each file alone, one folder each, one engine for all of them.
        const parent = args.out ?? base ?? '.';
        const suffix = args.out || base ? '' : '-vtp';
        const taken = new Set();
        let failed = 0;
        for (const file of args.files) {
            const stem = slugify(basename(file).replace(/\.[^.]+$/, '')) || 'recording';
            let name = `${stem}${suffix}`;
            for (let n = 2; taken.has(name); n++)
                name = `${stem}-${n}${suffix}`;
            taken.add(name);
            const out = join(parent, name);
            if (args.skipExisting && existsSync(join(out, 'report.md'))) {
                emit(flags, { ok: true, file, out: resolve(out), skipped: true }, `${file}: skipped (${out} has a report)\n`);
                continue;
            }
            try {
                const result = await distillFiles([file], { ...common, out });
                progress.clear();
                emit(flags, { ...result, file }, summary(result));
            }
            catch (error) {
                // Stop the batch for what every file would hit (interrupted, engine missing); carry on past one bad file.
                if (signal.aborted ||
                    error instanceof MissingDependencyError ||
                    error instanceof OfflineViolationError)
                    throw error;
                failed++;
                progress.clear();
                const hint = hintOf(error);
                emit(flags, { ok: false, file, error: message(error), ...(hint ? { hint } : {}) }, `${file}: FAILED ${message(error)}${hint ? ` (→ ${hint})` : ''}\n`);
            }
        }
        if (!flags.json && !flags.quiet && args.files.length > 1) {
            process.stderr.write(`vtp: ${args.files.length - failed}/${args.files.length} done${failed ? `, ${failed} failed` : ''}\n`);
        }
        return failed ? EXIT.failed : EXIT.ok;
    }
    finally {
        await transcriber?.close();
        release?.();
    }
}
/** One result: a JSON line with --json, the human line otherwise. */
function emit(flags, json, text) {
    process.stdout.write(flags.json ? `${JSON.stringify(json)}\n` : text);
}
function summary(r) {
    const voices = r.speakers ? `, ${r.speakers} voice${r.speakers === 1 ? '' : 's'}` : '';
    const engine = r.offline
        ? r.fromCache
            ? ', offline, transcript from cache'
            : ', offline'
        : r.billedMinutes
            ? `, ${r.billedMinutes} min billed`
            : r.fromCache
                ? ', transcript from cache'
                : '';
    return [
        `${r.title}: ${r.duration}, ${r.frames} keyframes, ${r.lines} lines${voices}${engine} (${(r.wallMs / 1000).toFixed(1)} s)`,
        `report: ${r.report}`,
        r.speakers >= 2 ? `name the voices: vtp name '${r.out}' 1=Name 2=Name` : '',
        '',
    ]
        .filter((l, i, all) => l || i === all.length - 1)
        .join('\n');
}
function runRebuild(command, positionals, flags) {
    const [dir, ...rest] = positionals;
    if (!dir)
        throw new UsageError(`which folder?`, `vtp ${command} <folder>${command === 'name' ? ' 1=Name' : ''}`);
    if (command === 'name' && !rest.length)
        throw new UsageError('no names given', 'vtp name <folder> 1=Sal 2=Steven');
    if (command === 'report' && rest.length)
        throw new UsageError(`unexpected: ${rest.join(' ')}`, 'vtp report <folder>');
    const result = rebuildFolder(dir, command === 'name' ? parseSpeakerNames(rest) : []);
    if (flags.json) {
        process.stdout.write(`${JSON.stringify(result)}\n`);
        return;
    }
    const voices = result.takes
        .map((t) => t.speakers.length
        ? `${result.takes.length > 1 ? `part ${t.part}: ` : ''}${t.speakers.map((s) => (s.name ? `S${s.id}=${s.name}` : `S${s.id}`)).join(' ')}`
        : '')
        .filter(Boolean)
        .join('; ');
    process.stdout.write(`rewrote ${result.report}${voices ? ` (${voices})` : ''}\n`);
}
/** --model for the offline commands: a Whisper model name, or the default. */
function whisperModelArg(value) {
    const model = value ?? DEFAULT_WHISPER_MODEL;
    if (!isWhisperModel(model)) {
        throw new UsageError(`--model ${model} isn't a Whisper model offline mode knows`, `use one of ${Object.keys(WHISPER_MODELS).join(', ')}`);
    }
    return model;
}
async function runDoctor(values, flags) {
    const offlineOnly = Boolean(values.offline);
    const model = whisperModelArg(values.model);
    const checks = [];
    for (const tool of ['ffmpeg', 'ffprobe']) {
        try {
            checks.push({ name: tool, ok: true, detail: await ffmpegVersion(tool), required: true });
        }
        catch (error) {
            checks.push({
                name: tool,
                ok: false,
                detail: message(error),
                hint: hintOf(error),
                required: true,
            });
        }
    }
    try {
        await canvasReady();
        checks.push({ name: '@napi-rs/canvas', ok: true, detail: 'loads', required: false });
    }
    catch (error) {
        checks.push({
            name: '@napi-rs/canvas',
            ok: false,
            detail: message(error),
            hint: hintOf(error),
            required: false,
        });
    }
    try {
        const key = findDeepgramKey();
        checks.push(key
            ? {
                name: 'deepgram key',
                ok: true,
                detail: `${key.source === 'env' ? 'DEEPGRAM_API_KEY' : key.source} (fp ${key.fingerprint})`,
                required: false,
            }
            : { name: 'deepgram key', ok: false, detail: 'not found', hint: KEY_HINT, required: false });
    }
    catch (error) {
        checks.push({
            name: 'deepgram key',
            ok: false,
            detail: message(error),
            hint: hintOf(error),
            required: false,
        });
    }
    checks.push({ name: 'cache', ok: true, detail: cacheDir(), required: false });
    checks.push({
        name: 'runtime',
        ok: true,
        detail: process.versions.bun ? `bun ${process.versions.bun}` : `node ${process.versions.node}`,
        required: false,
    });
    const offline = await offlineChecks({ model });
    const offlineReady = offline.every((c) => c.ok || !c.required) && checks.every((c) => c.ok || !c.required);
    for (const c of offline)
        checks.push({ ...c, required: false });
    const ok = checks.every((c) => c.ok || !c.required);
    // A full run means the Deepgram path; offline is reported alongside and judged on its own with --offline.
    const full = checks.filter((c) => !c.name.startsWith('offline')).every((c) => c.ok);
    const verdict = offlineOnly ? offlineReady : full;
    if (flags.json) {
        process.stdout.write(`${JSON.stringify({ ok: verdict, version: VERSION, online: full, offline: offlineReady, checks })}\n`);
    }
    else {
        for (const c of checks) {
            process.stdout.write(`${c.ok ? 'ok  ' : 'MISS'} ${c.name.padEnd(16)} ${c.detail}${c.hint ? `\n     → ${c.hint}` : ''}\n`);
        }
        process.stdout.write(full
            ? 'everything a full run needs is here\n'
            : ok
                ? 'some runs will need --no-frames or --no-transcribe\n'
                : 'ffmpeg is required\n');
        const speakers = offline.find((c) => c.name === 'offline speakers')?.ok;
        process.stdout.write(offlineReady
            ? `offline mode is ready${speakers ? '' : ' (with --no-speakers)'}\n`
            : "offline mode isn't ready: vtp offline setup\n");
    }
    return verdict ? EXIT.ok : EXIT.missing;
}
async function runOffline(values, rest, flags, signal) {
    const [sub, ...extra] = rest;
    if (!sub)
        return runDoctor({ ...values, offline: true }, flags);
    if (sub !== 'setup')
        throw new UsageError(`unknown: vtp offline ${sub}`, 'vtp offline setup, or vtp offline (status)');
    if (extra.length)
        throw new UsageError(`unexpected: ${extra.join(' ')}`, 'vtp offline setup [--model large-v3] [--no-speakers]');
    const model = whisperModelArg(values.model);
    const progress = new Progress(flags.quiet);
    let lastFile = '';
    let lastPct = -1;
    const onEvent = (e) => {
        if (e.kind === 'step')
            progress.note(`setup: ${e.step}${e.detail ? ` · ${e.detail}` : ''}`);
        else if (e.kind === 'download' && e.total) {
            const pct = Math.floor((e.done * 100) / e.total / 10) * 10;
            if (e.file !== lastFile || pct !== lastPct) {
                lastFile = e.file;
                lastPct = pct;
                progress.note(`setup: ${e.file} ${pct}%`);
            }
        }
    };
    const result = await offlineSetup({ model, speakers: !values['no-speakers'], onEvent, signal });
    if (flags.json) {
        process.stdout.write(`${JSON.stringify(result)}\n`);
    }
    else {
        for (const st of result.steps) {
            process.stdout.write(`${st.ok ? 'ok  ' : 'FAIL'} ${st.name.padEnd(22)} ${st.detail}${st.hint ? `\n     → ${st.hint}` : ''}\n`);
        }
        process.stdout.write(result.ok
            ? `offline mode is ready (${result.dir}): vtp --offline <file>\n`
            : `offline mode isn't ready yet; fix what failed and run vtp offline setup again\n`);
    }
    return result.ok ? EXIT.ok : EXIT.missing;
}
async function runToken(values, flags) {
    const ttl = z.coerce.number().int().min(1).max(3600).default(60).safeParse(values.ttl);
    if (!ttl.success)
        throw zodUsage(ttl.error);
    const minted = await mintDeepgramToken(requireDeepgramKey().key, { ttlSeconds: ttl.data });
    process.stdout.write(flags.json ? `${JSON.stringify(minted)}\n` : `${minted.token}\n`);
}
// ── errors ───────────────────────────────────────────────────────────────
function message(error) {
    return error instanceof Error ? error.message : String(error);
}
function hintOf(error) {
    return error instanceof VtpError ? error.hint : undefined;
}
function exitFor(error, signal) {
    if (signal.aborted)
        return EXIT.interrupted;
    if (error instanceof UsageError)
        return EXIT.usage;
    if (error instanceof MissingDependencyError || error instanceof MissingKeyError)
        return EXIT.missing;
    return EXIT.failed;
}
function fail(error, flags, signal) {
    const code = exitFor(error, signal);
    const text = signal.aborted ? 'interrupted' : message(error);
    const hint = hintOf(error);
    if (flags.json) {
        process.stdout.write(`${JSON.stringify({ ok: false, error: text, ...(hint ? { hint } : {}), exitCode: code })}\n`);
    }
    process.stderr.write(`\nvtp: ${text}\n${hint ? `vtp: → ${hint}\n` : ''}`);
    return code;
}
const COMMANDS = new Set(['name', 'report', 'doctor', 'offline', 'token', 'warm', 'help']);
export async function main(argv) {
    const controller = new AbortController();
    const onSigint = () => controller.abort(new Error('interrupted'));
    process.once('SIGINT', onSigint);
    let flags = {
        json: argv.includes('--json'),
        quiet: argv.includes('--quiet') || argv.includes('-q'),
    };
    try {
        let parsed;
        try {
            parsed = parse(argv);
        }
        catch (error) {
            throw new UsageError(message(error), 'see vtp --help');
        }
        const { values, positionals } = parsed;
        flags = { json: Boolean(values.json), quiet: Boolean(values.quiet) };
        const head = positionals[0];
        const command = head && COMMANDS.has(head) && !existsSync(head) ? head : 'main';
        const rest = command === 'main' ? positionals : positionals.slice(1);
        if (values.version) {
            process.stdout.write(`${VERSION}\n`);
            return EXIT.ok;
        }
        if (command === 'help') {
            process.stdout.write(HELP[rest[0] ?? 'main'] ?? HELP.main ?? '');
            return EXIT.ok;
        }
        if (values.help || (command === 'main' && !rest.length)) {
            process.stdout.write(HELP[command] ?? '');
            return values.help ? EXIT.ok : EXIT.usage;
        }
        switch (command) {
            case 'name':
            case 'report':
                runRebuild(command, rest, flags);
                return EXIT.ok;
            case 'doctor':
                return await runDoctor(values, flags);
            case 'offline':
                return await runOffline(values, rest, flags, controller.signal);
            case 'token':
                await runToken(values, flags);
                return EXIT.ok;
            case 'warm':
                return await runMain(values, rest, flags, controller.signal, 'warm');
            default:
                return await runMain(values, rest, flags, controller.signal);
        }
    }
    catch (error) {
        return fail(error, flags, controller.signal);
    }
    finally {
        process.off('SIGINT', onSigint);
    }
}
const invoked = process.argv[1] ?? '';
if (/(?:^|[\\/])(?:vtp|video-to-prompt)(?:\.[cm]?[jt]s)?$/.test(invoked) ||
    invoked.endsWith('/cli/vtp.js') ||
    invoked.endsWith('/cli/vtp.ts')) {
    main(process.argv.slice(2)).then((code) => process.exit(code));
}
