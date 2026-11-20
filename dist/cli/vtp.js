#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { DEEPGRAM_MODEL, mintDeepgramToken } from '../deepgram.js';
import { mmss } from '../format.js';
import { cacheDir } from '../node/cache.js';
import { canvasReady } from '../node/canvas.js';
import { distillFiles, parseSpeakerNames, rebuildFolder, } from '../node/distill.js';
import { findDeepgramKey, KEY_HINT, PACKAGE_ROOT, requireDeepgramKey } from '../node/env.js';
import { MissingDependencyError, MissingKeyError, UsageError, VtpError } from '../node/errors.js';
import { ffmpegVersion } from '../node/ffmpeg.js';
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
  vtp name <folder> N=Name...      name the voices (1=Sal 2=Steven; rec-02:1=Sal for one part)
  vtp report <folder>              rewrite report.md, MANIFEST and transcripts from recording.json
  vtp doctor                       check ffmpeg, @napi-rs/canvas and the Deepgram key
  vtp token [--ttl 60]             mint a short-lived Deepgram token (for a browser distill)
  vtp <command> --help             options for one command

Reads anything ffmpeg reads: mp4 mov mkv webm m4a wav mp3 flac ogg. Audio-only
files get a transcript and a report, no frames.

options:
  -o, --out <dir>        where to write (default: ./<title>-vtp, or $VTP_OUT_DIR/<title>)
  -t, --title <text>     the report's title (default: the first file's name)
      --terms <a,b,...>  names and jargon to listen for: people, products, places (repeatable)
      --lang <tag>       spoken language, BCP-47 (default en; "multi" for mixed languages)
      --model <name>     Deepgram model (default ${DEEPGRAM_MODEL})
      --no-frames        words only: no keyframes or contact sheets
      --no-transcribe    frames only: no Deepgram request
      --no-cache         transcribe again even when this file was heard before (bills again)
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

examples:
  vtp call.mp4 --terms "Steven,DaySmart,LUCY" --json
  vtp part1.webm part2.webm -o ./bug-report
  vtp memo.m4a --no-frames
  vtp name ./call-vtp 1=Sal 2=Steven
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
    doctor: `vtp doctor

Checks ffmpeg and ffprobe, @napi-rs/canvas, the Deepgram key (fingerprint
only), and the cache folder. Exit 0 when a full run would work, 3 otherwise.

options: --json, -h/--help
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
        .regex(/^(multi|[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*)$/, 'a BCP-47 tag like en, en-US, es, or multi')
        .default('en'),
    model: z
        .string()
        .regex(/^[a-z0-9-]+$/, 'a Deepgram model name like nova-3')
        .default(DEEPGRAM_MODEL),
    frames: z.boolean(),
    transcribe: z.boolean(),
    cache: z.boolean(),
    video: z.enum(['link', 'copy', 'none']).default('link'),
    crop: cropSchema.optional(),
    sheetWidth: z.coerce.number().int().min(600).max(2576).optional(),
    shareAudio: z.boolean(),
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
    last = '';
    lastAt = 0;
    signatures = '';
    stage = '';
    tty = Boolean(process.stderr.isTTY);
    constructor(quiet) {
        this.quiet = quiet;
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
                transcribe: 'transcribing (Deepgram)',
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
// ── commands ─────────────────────────────────────────────────────────────
async function runMain(values, files, flags, signal) {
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
        video: values.video,
        crop: values.crop,
        sheetWidth: values['sheet-width'],
        shareAudio: Boolean(values['share-audio']),
    });
    if (!parsed.success)
        throw zodUsage(parsed.error);
    const args = parsed.data;
    if (!args.frames && !args.transcribe) {
        throw new UsageError('--no-frames and --no-transcribe leave nothing to do', 'drop one of them');
    }
    const first = args.files[0] ?? 'recording';
    const title = args.title?.trim() || (first.split('/').pop() ?? first).replace(/\.[^.]+$/, '');
    const base = process.env.VTP_OUT_DIR;
    const out = args.out ??
        (base ? join(base, slugify(title) || 'recording') : `./${slugify(title) || 'recording'}-vtp`);
    if (args.transcribe) {
        const key = requireDeepgramKey();
        const progress = new Progress(flags.quiet);
        progress.note(`Deepgram key from ${key.source === 'env' ? 'DEEPGRAM_API_KEY' : key.source} (fp ${key.fingerprint})`);
    }
    const progress = new Progress(flags.quiet);
    const result = await distillFiles(args.files, {
        out,
        title,
        transcribe: args.transcribe,
        frames: args.frames,
        cache: args.cache,
        video: args.video,
        ...(args.crop ? { crop: args.crop } : {}),
        ...(args.sheetWidth ? { sheetWidth: args.sheetWidth } : {}),
        deepgram: {
            model: args.model,
            language: args.lang,
            keyterms: args.terms,
            mipOptOut: !args.shareAudio,
        },
        signal,
        onProgress: (e) => progress.on(e),
    });
    progress.clear();
    if (flags.json) {
        process.stdout.write(`${JSON.stringify(result)}\n`);
    }
    else {
        process.stdout.write(summary(result));
    }
}
function summary(r) {
    const voices = r.speakers ? `, ${r.speakers} voice${r.speakers === 1 ? '' : 's'}` : '';
    const billed = r.billedMinutes
        ? `, ${r.billedMinutes} min billed`
        : r.fromCache
            ? ', transcript from cache'
            : '';
    return [
        `${r.title}: ${r.duration}, ${r.frames} keyframes, ${r.lines} lines${voices}${billed} (${(r.wallMs / 1000).toFixed(1)} s)`,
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
async function runDoctor(flags) {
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
    const ok = checks.every((c) => c.ok || !c.required);
    const full = checks.every((c) => c.ok);
    if (flags.json) {
        process.stdout.write(`${JSON.stringify({ ok: full, version: VERSION, checks })}\n`);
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
    }
    return full ? EXIT.ok : EXIT.missing;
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
const COMMANDS = new Set(['name', 'report', 'doctor', 'token', 'help']);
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
                return await runDoctor(flags);
            case 'token':
                await runToken(values, flags);
                return EXIT.ok;
            default:
                await runMain(values, rest, flags, controller.signal);
                return EXIT.ok;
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
