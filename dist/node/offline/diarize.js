import { existsSync } from 'node:fs';
import { cpus } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { z } from 'zod';
import { throwIfAborted } from '../../cancel.js';
import { VtpError } from '../errors.js';
export { DIARIZE_THRESHOLD, DIARIZER_HINT, diarizerReady } from './diarize-core.js';
/**
 * Who spoke when, on this machine, in a worker thread. Then each word gets
 * the voice whose turn covers most of it.
 */
const reply = z.union([
    z.object({
        ok: z.literal(true),
        turns: z.array(z.object({ start: z.number(), end: z.number(), speaker: z.number().int() })),
    }),
    z.object({ ok: z.literal(false), error: z.string() }),
]);
/** The worker's file: .js beside the built code, .ts when run from source under Bun. */
function workerUrl() {
    const js = new URL('./diarize-worker.js', import.meta.url);
    if (existsSync(fileURLToPath(js)))
        return js;
    return new URL('./diarize-worker.ts', import.meta.url);
}
export async function diarize(audio, opts) {
    throwIfAborted(opts.signal);
    const { signal, ...rest } = opts;
    const job = {
        ...rest,
        // A copy: the take's audio stays with the transcriber while this one moves to the worker.
        audio: audio.slice(),
        threads: opts.threads ?? Math.max(1, Math.min(16, Math.floor(cpus().length / 2))),
    };
    const worker = new Worker(workerUrl(), { workerData: job, transferList: [job.audio.buffer] });
    try {
        return await new Promise((resolve, reject) => {
            const onAbort = () => {
                void worker.terminate();
                reject(signal?.reason instanceof Error ? signal.reason : new Error('aborted'));
            };
            signal?.addEventListener('abort', onAbort, { once: true });
            worker.once('message', (msg) => {
                signal?.removeEventListener('abort', onAbort);
                const parsed = reply.safeParse(msg);
                if (!parsed.success)
                    reject(new VtpError('the diarizer answered in an unexpected shape'));
                else if (parsed.data.ok)
                    resolve(parsed.data.turns);
                else
                    reject(new VtpError(`the diarizer failed: ${parsed.data.error}`));
            });
            worker.once('error', (error) => {
                signal?.removeEventListener('abort', onAbort);
                reject(error);
            });
            worker.once('exit', (code) => {
                signal?.removeEventListener('abort', onAbort);
                if (code !== 0)
                    reject(new VtpError(`the diarizer stopped (exit ${code})`));
            });
        });
    }
    finally {
        void worker.terminate();
    }
}
/** Words heard closer than this to a turn (seconds) still take its voice when no turn covers them. */
const NEAR_SEC = 1.0;
/**
 * Each word takes the voice whose turns overlap it most; a word in a gap
 * takes the nearest turn within NEAR_SEC, else stays unassigned. Pure.
 */
export function assignSpeakers(words, turns) {
    if (!turns.length)
        return words;
    const sorted = [...turns].sort((a, b) => a.start - b.start);
    let from = 0;
    return words.map((w) => {
        while (from < sorted.length && (sorted[from]?.end ?? 0) < w.start - NEAR_SEC)
            from++;
        const overlap = new Map();
        let nearest;
        for (let i = from; i < sorted.length; i++) {
            const t = sorted[i];
            if (!t)
                continue;
            if (t.start > w.end + NEAR_SEC)
                break;
            const ov = Math.min(w.end, t.end) - Math.max(w.start, t.start);
            if (ov > 0 || (ov === 0 && w.end === w.start && t.start <= w.start && w.start <= t.end)) {
                overlap.set(t.speaker, (overlap.get(t.speaker) ?? 0) + Math.max(ov, 1e-6));
            }
            const dist = Math.max(0, t.start - w.end, w.start - t.end);
            if (!nearest || dist < nearest.dist)
                nearest = { speaker: t.speaker, dist };
        }
        let speaker;
        let most = 0;
        for (const [id, ov] of overlap) {
            if (ov > most) {
                most = ov;
                speaker = id;
            }
        }
        if (speaker === undefined && nearest && nearest.dist <= NEAR_SEC)
            speaker = nearest.speaker;
        return speaker === undefined ? w : { ...w, speaker };
    });
}
