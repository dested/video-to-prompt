import { z } from 'zod';
import { encodeWav, SAMPLE_RATE } from './audio.js';
import { throwIfAborted } from './cancel.js';
import { rankByTalk, speakerStats } from './speakers.js';
/**
 * The built-in speech engine: Deepgram's pre-recorded API, one request per
 * take, so the diarizer numbers voices across the whole file rather than per
 * chunk. Browser-safe (fetch only). A browser authenticates with a short-lived
 * token its server mints (`fetchToken`); a server or the CLI with the key.
 *
 * The mapping from Deepgram's words to the format's lines lives here once, for
 * every caller: the CLI, a browser distill, a host re-reading a cached
 * response.
 */
export const DEEPGRAM_LISTEN_URL = 'https://api.deepgram.com/v1/listen';
export const DEEPGRAM_GRANT_URL = 'https://api.deepgram.com/v1/auth/grant';
/** Deepgram's most accurate pre-recorded model (checked 2026-11-20: Flux is streaming-only). */
export const DEEPGRAM_MODEL = 'nova-3';
/** Keyterm prompting caps the terms at 500 tokens; past ~100 terms it stops helping. */
const MAX_KEYTERMS = 100;
/** A pause this long inside one voice starts a new line. */
const PAUSE_MS = 1500;
/** A sentence end closes a line once it holds this many words… */
const SENTENCE_WORDS = 6;
/** …or has run this long, so "Okay. So that…" stays one line and a speech becomes several. */
const SENTENCE_MS = 2500;
/** Past this, a comma closes the line too. */
const SOFT_MAX_MS = 15000;
/** Past this, the line closes at the next word whatever it is. */
const HARD_MAX_MS = 30000;
/** Retries after a 429 or 5xx, and the waits before them. */
const RETRY_WAITS_MS = [2000, 8000];
/** The query string for one pre-recorded request. */
export function deepgramParams(opts = {}) {
    const q = new URLSearchParams();
    q.set('model', opts.model ?? DEEPGRAM_MODEL);
    q.set('language', opts.language ?? 'en');
    q.set('smart_format', 'true');
    q.set('punctuate', 'true');
    q.set('utterances', 'true');
    q.set('paragraphs', 'true');
    if (opts.diarize ?? true)
        q.set('diarize_model', 'latest');
    if (opts.mipOptOut ?? true)
        q.set('mip_opt_out', 'true');
    for (const term of cleanKeyterms(opts.keyterms))
        q.append('keyterm', term);
    return q;
}
/** Trimmed, de-duplicated, capped. Weights (`term:2`) aren't supported and would silently boost nothing, so they're stripped. */
export function cleanKeyterms(terms) {
    const seen = new Set();
    const out = [];
    for (const raw of terms ?? []) {
        const term = raw
            .replace(/:\s*-?\d+(?:\.\d+)?$/, '')
            .replace(/\s+/g, ' ')
            .trim();
        const key = term.toLowerCase();
        if (!term || seen.has(key))
            continue;
        seen.add(key);
        out.push(term);
        if (out.length >= MAX_KEYTERMS)
            break;
    }
    return out;
}
const word = z.object({
    word: z.string(),
    punctuated_word: z.string().optional(),
    start: z.number(),
    end: z.number(),
    confidence: z.number().optional(),
    speaker: z.number().int().optional(),
    speaker_confidence: z.number().optional(),
});
const modelInfo = z.object({
    name: z.string().optional(),
    version: z.string().optional(),
    arch: z.string().optional(),
});
/** The parts of a pre-recorded response this library reads. Everything else rides along unread. */
export const deepgramResponseSchema = z.object({
    metadata: z.object({
        request_id: z.string(),
        duration: z.number().optional(),
        channels: z.number().optional(),
        models: z.array(z.string()).optional(),
        model_info: z.record(z.string(), modelInfo).optional(),
    }),
    results: z.object({
        channels: z
            .array(z.object({
            alternatives: z.array(z.object({
                transcript: z.string().optional(),
                words: z.array(word).optional(),
            })),
        }))
            .min(1),
    }),
});
/** A pre-recorded response, checked. Throws an error naming what was wrong. */
export function parseDeepgram(json) {
    const parsed = deepgramResponseSchema.safeParse(json);
    if (parsed.success)
        return parsed.data;
    const issue = parsed.error.issues[0];
    const where = issue ? `${issue.path.join('.') || '(root)'}: ${issue.message}` : 'unknown shape';
    throw new Error(`Deepgram answered with a response this library can't read (${where})`);
}
/**
 * Names spelled as the caller spelled them: a keyterm the engine heard but
 * cased its own way ("Lucy" for LUCY) takes the keyterm's casing. Only where
 * the word was already capitalized, so "a dash of" never becomes "a DASH of".
 */
export function matchKeytermCase(text, keyterms = []) {
    let out = text;
    for (const term of cleanKeyterms(keyterms)) {
        if (term === term.toLowerCase())
            continue;
        const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
        out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'giu'), (hit) => (hit === term || hit[0] !== hit[0]?.toUpperCase() ? hit : term));
    }
    return out;
}
/** Words → the format's lines and voices. The one mapping every caller uses. */
export function transcriptFromDeepgram(res, opts = {}) {
    const words = res.results.channels[0]?.alternatives[0]?.words ?? [];
    const segments = linesFromWords(words).map((seg) => opts.keyterms?.length ? { ...seg, text: matchKeytermCase(seg.text, opts.keyterms) } : seg);
    const info = Object.values(res.metadata.model_info ?? {})[0];
    const arch = info?.arch ?? info?.name ?? DEEPGRAM_MODEL;
    const diarized = segments.some((s) => s.speaker !== undefined);
    return {
        segments,
        speakers: speakerStats(segments),
        requestId: res.metadata.request_id,
        durationMs: Math.round((res.metadata.duration ?? 0) * 1000),
        label: `Deepgram ${arch}${diarized ? ', voices told apart by its diarizer' : ''}`,
        ...(info?.name ? { model: info.version ? `${info.name} ${info.version}` : info.name } : {}),
    };
}
/**
 * Words into lines a person reads and a frame can be pinned to: a line never
 * spans two voices or a long pause, closes at a sentence end once it has some
 * substance, and never runs past HARD_MAX_MS. Voices are ranked by talk time.
 */
export function linesFromWords(words) {
    const talk = new Map();
    const firstHeard = new Map();
    for (const w of words) {
        if (w.speaker === undefined)
            continue;
        talk.set(w.speaker, (talk.get(w.speaker) ?? 0) + Math.max(0, w.end - w.start));
        if (!firstHeard.has(w.speaker))
            firstHeard.set(w.speaker, w.start);
    }
    const rank = rankByTalk(talk, firstHeard);
    const out = [];
    let run = [];
    const close = () => {
        const first = run[0];
        const last = run[run.length - 1];
        if (!first || !last)
            return;
        const text = run
            .map((w) => w.punctuated_word ?? w.word)
            .join(' ')
            .replace(/\s+/g, ' ')
            .trim();
        if (text) {
            const t = Math.round(first.start * 1000);
            const seg = { t, d: Math.max(1, Math.round(last.end * 1000) - t), text };
            const speaker = first.speaker === undefined ? undefined : rank.get(first.speaker);
            if (speaker !== undefined)
                seg.speaker = speaker;
            out.push(seg);
        }
        run = [];
    };
    for (const w of words) {
        const first = run[0];
        const prev = run[run.length - 1];
        if (first && prev) {
            const gap = (w.start - prev.end) * 1000;
            const span = (prev.end - first.start) * 1000;
            const said = prev.punctuated_word ?? prev.word;
            const sentenceEnd = /[.?!…]["')\]]*$/.test(said);
            const comma = /[,;:—–-]["')\]]*$/.test(said);
            if (w.speaker !== first.speaker ||
                gap >= PAUSE_MS ||
                (sentenceEnd && (run.length >= SENTENCE_WORDS || span >= SENTENCE_MS)) ||
                (comma && span >= SOFT_MAX_MS) ||
                span >= HARD_MAX_MS) {
                close();
            }
        }
        run.push(w);
    }
    close();
    return out;
}
/**
 * A `Transcriber` for `distill`: the take's audio to Deepgram in one request,
 * words back as lines with voices ranked. With `cached`, a take heard before
 * costs nothing.
 */
export function deepgramTranscriber(opts) {
    if (!opts.apiKey && !opts.fetchToken) {
        throw new Error('deepgramTranscriber needs apiKey (server/CLI) or fetchToken (browser)');
    }
    const model = opts.model ?? DEEPGRAM_MODEL;
    return {
        id: 'deepgram',
        label: `Deepgram ${model}`,
        run: async (audio, ctx) => {
            const heard = await runDeepgram(audio, ctx.sampleRate, opts, ctx.clip?.hash, ctx.signal);
            opts.onHeard?.(heard, ctx.clip);
            ctx.onProgress(1);
            return heard;
        },
    };
}
async function runDeepgram(audio, sampleRate, opts, key, signal) {
    const hit = opts.cached ? await opts.cached(key) : null;
    if (hit) {
        const t = transcriptFromDeepgram(parseDeepgram(hit), opts);
        return { ...heardOf(t), fromCache: true };
    }
    throwIfAborted(signal);
    const encoded = await (opts.encode ?? wavBody)(audio, sampleRate);
    const raw = await requestDeepgram(encoded, opts, signal);
    const t = transcriptFromDeepgram(parseDeepgram(raw), opts);
    await opts.onResponse?.(raw, key);
    return { ...heardOf(t), fromCache: false };
}
function heardOf(t) {
    return {
        segments: t.segments,
        label: t.label,
        speakers: t.speakers,
        requestId: t.requestId,
        billedMs: t.durationMs,
    };
}
async function wavBody(audio, sampleRate) {
    // encodeWav writes distill's rate; anything else needs the caller's own `encode`.
    if (sampleRate !== SAMPLE_RATE)
        throw new Error(`WAV encoding expects ${SAMPLE_RATE} Hz audio, got ${sampleRate}`);
    return { body: encodeWav(audio), contentType: 'audio/wav' };
}
/** POST the audio; retry what's worth retrying; say what to do about the rest. */
async function requestDeepgram(audio, opts, signal) {
    const doFetch = opts.fetch ?? fetch;
    const url = `${DEEPGRAM_LISTEN_URL}?${deepgramParams(opts).toString()}`;
    for (let attempt = 0;; attempt++) {
        throwIfAborted(signal);
        const authorization = opts.apiKey
            ? `Token ${opts.apiKey}`
            : `Bearer ${await (opts.fetchToken?.(signal) ?? Promise.reject(new Error('no Deepgram auth')))}`;
        let res;
        try {
            res = await doFetch(url, {
                method: 'POST',
                headers: { Authorization: authorization, 'Content-Type': audio.contentType },
                body: audio.body,
                signal,
            });
        }
        catch (error) {
            throwIfAborted(signal);
            const wait = RETRY_WAITS_MS[attempt];
            if (wait === undefined) {
                throw new Error(`couldn't reach Deepgram (${errorText(error)}); check the network and run again`);
            }
            await sleep(wait, signal);
            continue;
        }
        if (res.ok)
            return res.json();
        const body = await res.text().catch(() => '');
        const wait = RETRY_WAITS_MS[attempt];
        if ((res.status === 429 || res.status >= 500) && wait !== undefined) {
            await sleep(wait, signal);
            continue;
        }
        throw new Error(deepgramError(res.status, body));
    }
}
/** Deepgram's error bodies come in a legacy and a modern shape. */
const refusal = z.object({
    err_msg: z.string().optional(),
    message: z.string().optional(),
    reason: z.string().optional(),
});
/** Deepgram's own words for a refusal, plus what to do about it. */
export function deepgramError(status, body) {
    let detail = body.slice(0, 300);
    try {
        const json = JSON.parse(body);
        const said = refusal.safeParse(json);
        if (said.success) {
            const msg = said.data.err_msg ?? said.data.message ?? said.data.reason;
            if (msg)
                detail = msg;
        }
    }
    catch {
        // not JSON: the raw text is the detail
    }
    const fix = status === 401 || status === 403
        ? ' — the key or token was refused; mint a fresh key with `keys` (provider deepgram) or check DEEPGRAM_API_KEY'
        : status === 402
            ? ' — the Deepgram project is out of credit'
            : status === 400
                ? ' — Deepgram rejected the request (an unsupported language/model pair, or too many keyterms?)'
                : '';
    return `Deepgram answered ${status}: ${detail}${fix}`;
}
function errorText(error) {
    return error instanceof Error ? error.message : String(error);
}
function sleep(ms, signal) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, ms);
        signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(signal.reason instanceof Error ? signal.reason : new Error('cancelled'));
        }, { once: true });
    });
}
/** Deepgram's short-lived token (a JWT, Bearer scheme) and how long it lasts. */
export const deepgramGrantSchema = z.object({
    access_token: z.string().min(1),
    expires_in: z.number().optional(),
});
/**
 * Server side: trade the long-lived key for a token a browser may hold
 * (`POST /v1/auth/grant`, up to 3600 s, default here 60). Exported from the
 * node entry; it lives here only because it is plain fetch.
 */
export async function mintDeepgramToken(apiKey, opts = {}) {
    const ttl = Math.min(3600, Math.max(1, Math.round(opts.ttlSeconds ?? 60)));
    const doFetch = opts.fetch ?? fetch;
    const res = await doFetch(DEEPGRAM_GRANT_URL, {
        method: 'POST',
        headers: { Authorization: `Token ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ttl_seconds: ttl }),
        signal: opts.signal,
    });
    if (!res.ok)
        throw new Error(deepgramError(res.status, await res.text().catch(() => '')));
    const grant = deepgramGrantSchema.parse(await res.json());
    return { token: grant.access_token, expiresIn: grant.expires_in ?? ttl };
}
