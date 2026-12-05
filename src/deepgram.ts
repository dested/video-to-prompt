import { z } from 'zod'
import { encodeWav, encodeWavChannels, SAMPLE_RATE } from './audio.js'
import { throwIfAborted } from './cancel.js'
import { channelsSpec, dropBleed, type ChannelRole } from './channels.js'
import type { Heard, Transcriber } from './distill.js'
import { rankByTalk, speakerStats } from './speakers.js'
import type { Speaker, TranscriptSegment } from './types.js'
import { dropUnheard } from './unheard.js'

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

export const DEEPGRAM_LISTEN_URL = 'https://api.deepgram.com/v1/listen'
export const DEEPGRAM_GRANT_URL = 'https://api.deepgram.com/v1/auth/grant'
/** Deepgram's most accurate pre-recorded model (checked 2026-11-20: Flux is streaming-only). */
export const DEEPGRAM_MODEL = 'nova-3'
/** Keyterm prompting caps the terms at 500 tokens; past ~100 terms it stops helping. */
const MAX_KEYTERMS = 100
/** A pause this long inside one voice starts a new line. */
const PAUSE_MS = 1500
/** A sentence end closes a line once it holds this many words… */
const SENTENCE_WORDS = 6
/** …or has run this long, so "Okay. So that…" stays one line and a speech becomes several. */
const SENTENCE_MS = 2500
/** Past this, a comma closes the line too. */
const SOFT_MAX_MS = 15000
/** Past this, the line closes at the next word whatever it is. */
const HARD_MAX_MS = 30000
/** Retries after a 429 or 5xx, and the waits before them. */
const RETRY_WAITS_MS = [2000, 8000]

export interface DeepgramOptions {
  /** Default `nova-3`. */
  model?: string
  /** BCP-47 tag, default `en`. `multi` for code-switching speech. */
  language?: string
  /** Names and jargon to listen for (keyterm prompting, nova-3): people, products, places. */
  keyterms?: string[]
  /** Tell voices apart (diarization). Default true. */
  diarize?: boolean
  /**
   * Keep this audio out of Deepgram's Model Improvement Program. Default true:
   * recordings are private by default (opting out stopped costing more in
   * March 2026 for pay-as-you-go and Growth plans).
   */
  mipOptOut?: boolean
  /** Transcribe each channel on its own (1.7+): `multichannel=true`. */
  multichannel?: boolean
}

/** The query string for one pre-recorded request. */
export function deepgramParams(opts: DeepgramOptions = {}): URLSearchParams {
  const q = new URLSearchParams()
  q.set('model', opts.model ?? DEEPGRAM_MODEL)
  q.set('language', opts.language ?? 'en')
  q.set('smart_format', 'true')
  q.set('punctuate', 'true')
  q.set('utterances', 'true')
  q.set('paragraphs', 'true')
  if (opts.diarize ?? true) q.set('diarize_model', 'latest')
  if (opts.mipOptOut ?? true) q.set('mip_opt_out', 'true')
  if (opts.multichannel) q.set('multichannel', 'true')
  for (const term of cleanKeyterms(opts.keyterms)) q.append('keyterm', term)
  return q
}

/** Trimmed, de-duplicated, capped. Weights (`term:2`) aren't supported and would silently boost nothing, so they're stripped. */
export function cleanKeyterms(terms: string[] | undefined): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of terms ?? []) {
    const term = raw
      .replace(/:\s*-?\d+(?:\.\d+)?$/, '')
      .replace(/\s+/g, ' ')
      .trim()
    const key = term.toLowerCase()
    if (!term || seen.has(key)) continue
    seen.add(key)
    out.push(term)
    if (out.length >= MAX_KEYTERMS) break
  }
  return out
}

const word = z.object({
  word: z.string(),
  punctuated_word: z.string().optional(),
  start: z.number(),
  end: z.number(),
  confidence: z.number().optional(),
  speaker: z.number().int().optional(),
  speaker_confidence: z.number().optional(),
})

const modelInfo = z.object({
  name: z.string().optional(),
  version: z.string().optional(),
  arch: z.string().optional(),
})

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
      .array(
        z.object({
          alternatives: z.array(
            z.object({
              transcript: z.string().optional(),
              words: z.array(word).optional(),
            })
          ),
        })
      )
      .min(1),
  }),
})

export type DeepgramResponse = z.infer<typeof deepgramResponseSchema>
export type DeepgramWord = z.infer<typeof word>

/** A pre-recorded response, checked. Throws an error naming what was wrong. */
export function parseDeepgram(json: unknown): DeepgramResponse {
  const parsed = deepgramResponseSchema.safeParse(json)
  if (parsed.success) return parsed.data
  const issue = parsed.error.issues[0]
  const where = issue ? `${issue.path.join('.') || '(root)'}: ${issue.message}` : 'unknown shape'
  throw new Error(`Deepgram answered with a response this library can't read (${where})`)
}

export interface DeepgramTranscript {
  segments: TranscriptSegment[]
  speakers: Speaker[]
  requestId: string
  /** The audio Deepgram heard (and bills), ms. */
  durationMs: number
  /** "Deepgram nova-3, voices told apart". */
  label: string
  /** Deepgram's own name and version of the model that ran, when it said. */
  model?: string
}

/**
 * Names spelled as the caller spelled them: a keyterm the engine heard but
 * cased its own way ("Lucy" for LUCY) takes the keyterm's casing. Only where
 * the word was already capitalized, so "a dash of" never becomes "a DASH of".
 */
export function matchKeytermCase(text: string, keyterms: string[] = []): string {
  let out = text
  for (const term of cleanKeyterms(keyterms)) {
    if (term === term.toLowerCase()) continue
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')
    out = out.replace(
      new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'giu'),
      (hit) => (hit === term || hit[0] !== hit[0]?.toUpperCase() ? hit : term)
    )
  }
  return out
}

/**
 * The speech model that answered. A response can list helpers beside it (a
 * multichannel one names an "entity-detector" first): the speech model is the
 * one with an architecture, else the first of `models`, else any.
 */
function speechModel(res: DeepgramResponse): z.infer<typeof modelInfo> | undefined {
  const all = res.metadata.model_info ?? {}
  const first = res.metadata.models?.[0]
  return (
    Object.values(all).find((m) => m.arch) ??
    (first ? all[first] : undefined) ??
    Object.values(all)[0]
  )
}

/** Words → the format's lines and voices. The one mapping every caller uses. */
export function transcriptFromDeepgram(
  res: DeepgramResponse,
  opts: { keyterms?: string[] } = {}
): DeepgramTranscript {
  const words = res.results.channels[0]?.alternatives[0]?.words ?? []
  const segments = linesFromWords(words).map((seg) =>
    opts.keyterms?.length ? { ...seg, text: matchKeytermCase(seg.text, opts.keyterms) } : seg
  )
  const info = speechModel(res)
  const arch = info?.arch ?? info?.name ?? DEEPGRAM_MODEL
  const diarized = segments.some((s) => s.speaker !== undefined)
  return {
    segments,
    speakers: speakerStats(segments),
    requestId: res.metadata.request_id,
    durationMs: Math.round((res.metadata.duration ?? 0) * 1000),
    label: `Deepgram ${arch}${diarized ? ', voices told apart by its diarizer' : ''}`,
    ...(info?.name ? { model: info.version ? `${info.name} ${info.version}` : info.name } : {}),
  }
}

/** One voice of a channelled transcript: the id its lines carry, and where it was heard. */
export interface ChannelVoice {
  id: number
  /** 0-based channel. */
  channel: number
  /** Set for a channel the spec named: the one voice on it. */
  name?: string
}

export interface ChannelTranscript extends DeepgramTranscript {
  voices: ChannelVoice[]
  /** Words dropped from named channels as bleed (their mic heard another channel). */
  bleedWords: number
}

/** Raw voice ids, before ranking: a named channel is one voice, a diarized one is one per speaker. */
const rawVoice = (channel: number, speaker: number | undefined, named: boolean): number =>
  named ? (channel + 1) * 1000 : (channel + 1) * 1000 + 1 + (speaker ?? 0)

/**
 * A multichannel response (`multichannel=true`) → one transcript. Each
 * channel is read as its `roles` entry says: a named channel's words are all
 * that person's (minus bleed: words another channel said at the same moment,
 * picked up by an open mic); a `*` channel's voices are the diarizer's. A
 * channel with nothing on it adds nothing. With `audio` (each channel's
 * 16 kHz PCM), every line is also checked against its own channel's sound
 * (dropUnheard), so a silent channel can't invent a voice.
 *
 * Voice ids: the named channels first, in channel order (so "Sal" is S1 in
 * every take he spoke in), then the diarized voices, most talk first. Only
 * voices with a line get an id.
 */
export function transcriptFromChannels(
  res: DeepgramResponse,
  roles: ChannelRole[],
  opts: { keyterms?: string[]; audio?: Float32Array[]; sampleRate?: number } = {}
): ChannelTranscript {
  const heard = roles.map((_, c) => res.results.channels[c]?.alternatives[0]?.words ?? [])
  let bleedWords = 0
  const words = heard.map((own, c) => {
    if (roles[c]?.kind !== 'named') return own
    const other = heard.flatMap((w, d) => (d === c ? [] : w))
    const { kept, dropped } = dropBleed(own, other)
    bleedWords += dropped
    return kept
  })

  // Lines per channel, voices still raw; each channel's lines judged against its own sound.
  const raw: TranscriptSegment[] = []
  for (const [c, role] of roles.entries()) {
    const named = role.kind === 'named'
    const tagged = (words[c] ?? []).map((w) => ({ ...w, speaker: rawVoice(c, w.speaker, named) }))
    const identity = new Map(tagged.map((w) => [w.speaker, w.speaker]))
    let lines = linesFromWords(tagged, { rank: identity })
    const sound = opts.audio?.[c]
    if (sound) lines = dropUnheard(lines, sound, opts.sampleRate ?? SAMPLE_RATE)
    raw.push(...lines)
  }

  // Ids: named channels in channel order, then the diarized voices by talk time.
  const ids = new Map<number, number>()
  const voices: ChannelVoice[] = []
  const spoke = new Set(raw.map((l) => l.speaker))
  for (const [c, role] of roles.entries()) {
    const key = rawVoice(c, undefined, true)
    if (role.kind !== 'named' || !spoke.has(key)) continue
    ids.set(key, ids.size + 1)
    voices.push({ id: ids.size, channel: c, name: role.name })
  }
  const talk = new Map<number, number>()
  const first = new Map<number, number>()
  for (const l of raw) {
    if (l.speaker === undefined || ids.has(l.speaker)) continue
    talk.set(l.speaker, (talk.get(l.speaker) ?? 0) + (l.d ?? 0))
    if (!first.has(l.speaker)) first.set(l.speaker, l.t)
  }
  for (const [key] of rankByTalk(talk, first)) {
    ids.set(key, ids.size + 1)
    voices.push({ id: ids.size, channel: Math.floor(key / 1000) - 1 })
  }

  const segments = raw
    .map((l, order) => ({ l, order }))
    .sort((a, b) => a.l.t - b.l.t || a.order - b.order)
    .map(({ l }) => {
      const id = l.speaker === undefined ? undefined : ids.get(l.speaker)
      const { speaker: _raw, ...rest } = l
      const text = opts.keyterms?.length ? matchKeytermCase(rest.text, opts.keyterms) : rest.text
      return id === undefined ? { ...rest, text } : { ...rest, text, speaker: id }
    })
  const known = voices.flatMap((v) => (v.name ? [{ id: v.id, name: v.name }] : []))
  const info = speechModel(res)
  const arch = info?.arch ?? info?.name ?? DEEPGRAM_MODEL
  return {
    segments,
    speakers: speakerStats(segments, known),
    requestId: res.metadata.request_id,
    durationMs: Math.round((res.metadata.duration ?? 0) * 1000),
    label: `Deepgram ${arch}, ${channelsLabel(roles)}`,
    ...(info?.name ? { model: info.version ? `${info.name} ${info.version}` : info.name } : {}),
    voices,
    bleedWords,
  }
}

/** "channel 1 is Sal; channel 2's voices told apart by its diarizer" (channels counted from 1). */
export function channelsLabel(roles: ChannelRole[]): string {
  return roles
    .map((r, c) =>
      r.kind === 'named'
        ? `channel ${c + 1} is ${r.name}`
        : `channel ${c + 1}'s voices told apart by its diarizer`
    )
    .join('; ')
}

/**
 * Words into lines a person reads and a frame can be pinned to: a line never
 * spans two voices or a long pause, closes at a sentence end once it has some
 * substance, and never runs past HARD_MAX_MS. Voices are ranked by talk time.
 */
export function linesFromWords(
  words: DeepgramWord[],
  opts: {
    /** Raw speaker id → the id lines carry. Default: ranked by talk time. Ids it lacks stay as they are. */
    rank?: Map<number, number>
  } = {}
): TranscriptSegment[] {
  const talk = new Map<number, number>()
  const firstHeard = new Map<number, number>()
  for (const w of words) {
    if (w.speaker === undefined) continue
    talk.set(w.speaker, (talk.get(w.speaker) ?? 0) + Math.max(0, w.end - w.start))
    if (!firstHeard.has(w.speaker)) firstHeard.set(w.speaker, w.start)
  }
  const rank = opts.rank ?? rankByTalk(talk, firstHeard)

  const out: TranscriptSegment[] = []
  let run: DeepgramWord[] = []
  const close = () => {
    const first = run[0]
    const last = run[run.length - 1]
    if (!first || !last) return
    const text = run
      .map((w) => w.punctuated_word ?? w.word)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
    if (text) {
      const t = Math.round(first.start * 1000)
      const seg: TranscriptSegment = { t, d: Math.max(1, Math.round(last.end * 1000) - t), text }
      const speaker =
        first.speaker === undefined ? undefined : (rank.get(first.speaker) ?? first.speaker)
      if (speaker !== undefined) seg.speaker = speaker
      out.push(seg)
    }
    run = []
  }

  for (const w of words) {
    const first = run[0]
    const prev = run[run.length - 1]
    if (first && prev) {
      const gap = (w.start - prev.end) * 1000
      const span = (prev.end - first.start) * 1000
      const said = prev.punctuated_word ?? prev.word
      const sentenceEnd = /[.?!…]["')\]]*$/.test(said)
      const comma = /[,;:—–-]["')\]]*$/.test(said)
      if (
        w.speaker !== first.speaker ||
        gap >= PAUSE_MS ||
        (sentenceEnd && (run.length >= SENTENCE_WORDS || span >= SENTENCE_MS)) ||
        (comma && span >= SOFT_MAX_MS) ||
        span >= HARD_MAX_MS
      ) {
        close()
      }
    }
    run.push(w)
  }
  close()
  return out
}

/** The one fetch call this module makes; the global fetch fits it, and so does a test's fake. */
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>

/** The audio as it goes over the wire. */
export interface EncodedAudio {
  body: Blob
  contentType: string
}

export interface DeepgramTranscriberOptions extends DeepgramOptions {
  /**
   * A long-lived API key: servers and the CLI only. Never put one in a
   * browser bundle; give the browser `fetchToken` instead.
   */
  apiKey?: string
  /**
   * A short-lived token for each request, minted by your server
   * (`mintDeepgramToken` on `@dested/video-to-prompt/node`). Called right
   * before the upload, so a 60 s token is plenty.
   */
  fetchToken?: (signal?: AbortSignal) => Promise<string>
  /**
   * The audio's wire format. Default: 16-bit PCM WAV (every browser can make
   * one). With `channels`, the third argument holds each channel and the
   * encoding must keep them apart (`audio` is their mix).
   */
  encode?: (
    audio: Float32Array,
    sampleRate: number,
    channels?: Float32Array[]
  ) => Promise<EncodedAudio>
  /**
   * What each channel of the recording holds (1.7+): `parseChannels("Sal,*")`.
   * The request becomes `multichannel=true`, the platform hands the channels
   * over separately, and the transcript is built per channel (bleed dropped
   * from named ones). Absent: the mix, as always.
   */
  channels?: ChannelRole[]
  /** Answer from here instead of asking Deepgram (a cache). Return null to ask. */
  cached?: (key: string | undefined) => Promise<unknown>
  /** Every fresh response, raw, for a cache to keep. */
  onResponse?: (raw: unknown, key: string | undefined) => Promise<void> | void
  /** Every answer, fresh or cached, with what it cost: for a caller that reports billing. */
  onHeard?: (heard: DeepgramHeard, clip: { name: string; index: number } | undefined) => void
  /** Default: the global fetch. */
  fetch?: FetchLike
}

/** What a run of the Deepgram transcriber hands back: the lines, plus the request behind them. */
export type DeepgramHeard = Extract<Heard, { segments: TranscriptSegment[] }> & {
  requestId: string
  billedMs: number
  fromCache: boolean
  /** With `channels`: which channel each voice was heard on, and the named ones' names. */
  voices?: ChannelVoice[]
  /** With `channels`: words dropped from named channels as bleed. */
  bleedWords?: number
}

/**
 * A `Transcriber` for `distill`: the take's audio to Deepgram in one request,
 * words back as lines with voices ranked. With `cached`, a take heard before
 * costs nothing.
 */
export function deepgramTranscriber(opts: DeepgramTranscriberOptions): Transcriber {
  if (!opts.apiKey && !opts.fetchToken) {
    throw new Error('deepgramTranscriber needs apiKey (server/CLI) or fetchToken (browser)')
  }
  const model = opts.model ?? DEEPGRAM_MODEL
  const roles = opts.channels
  return {
    id: 'deepgram',
    label: `Deepgram ${model}`,
    ...(roles ? { channels: roles.length } : {}),
    run: async (audio, ctx) => {
      if (roles && ctx.channels?.length !== roles.length) {
        throw new Error(
          `the channel spec "${channelsSpec(roles)}" names ${roles.length} channel(s), but the audio came with ${ctx.channels?.length ?? 1}`
        )
      }
      const heard = await runDeepgram(
        audio,
        ctx.sampleRate,
        opts,
        ctx.clip?.hash,
        ctx.signal,
        roles ? ctx.channels : undefined
      )
      opts.onHeard?.(heard, ctx.clip)
      ctx.onProgress(1)
      return heard
    },
  }
}

async function runDeepgram(
  audio: Float32Array,
  sampleRate: number,
  opts: DeepgramTranscriberOptions,
  key: string | undefined,
  signal?: AbortSignal,
  channels?: Float32Array[]
): Promise<DeepgramHeard> {
  const roles = opts.channels
  const read = (raw: unknown): DeepgramTranscript | ChannelTranscript => {
    const res = parseDeepgram(raw)
    return roles
      ? transcriptFromChannels(res, roles, {
          ...(opts.keyterms ? { keyterms: opts.keyterms } : {}),
          ...(channels ? { audio: channels, sampleRate } : {}),
        })
      : transcriptFromDeepgram(res, opts)
  }
  const hit = opts.cached ? await opts.cached(key) : null
  if (hit) return { ...heardOf(read(hit)), fromCache: true }
  throwIfAborted(signal)
  const encoded = await (opts.encode ?? wavBody)(audio, sampleRate, channels)
  const raw = await requestDeepgram(encoded, { ...opts, multichannel: Boolean(roles) }, signal)
  const t = read(raw)
  await opts.onResponse?.(raw, key)
  return { ...heardOf(t), fromCache: false }
}

function heardOf(t: DeepgramTranscript | ChannelTranscript): Omit<DeepgramHeard, 'fromCache'> {
  return {
    segments: t.segments,
    label: t.label,
    speakers: t.speakers,
    requestId: t.requestId,
    billedMs: t.durationMs,
    ...('voices' in t ? { voices: t.voices, bleedWords: t.bleedWords } : {}),
  }
}

async function wavBody(
  audio: Float32Array,
  sampleRate: number,
  channels?: Float32Array[]
): Promise<EncodedAudio> {
  // encodeWav writes distill's rate; anything else needs the caller's own `encode`.
  if (sampleRate !== SAMPLE_RATE)
    throw new Error(`WAV encoding expects ${SAMPLE_RATE} Hz audio, got ${sampleRate}`)
  const body = channels ? encodeWavChannels(channels) : encodeWav(audio)
  return { body, contentType: 'audio/wav' }
}

/** POST the audio; retry what's worth retrying; say what to do about the rest. */
async function requestDeepgram(
  audio: EncodedAudio,
  opts: DeepgramTranscriberOptions,
  signal?: AbortSignal
): Promise<unknown> {
  const doFetch: FetchLike = opts.fetch ?? fetch
  const url = `${DEEPGRAM_LISTEN_URL}?${deepgramParams(opts).toString()}`
  for (let attempt = 0; ; attempt++) {
    throwIfAborted(signal)
    const authorization = opts.apiKey
      ? `Token ${opts.apiKey}`
      : `Bearer ${await (opts.fetchToken?.(signal) ?? Promise.reject(new Error('no Deepgram auth')))}`
    let res: Response
    try {
      res = await doFetch(url, {
        method: 'POST',
        headers: { Authorization: authorization, 'Content-Type': audio.contentType },
        body: audio.body,
        signal,
      })
    } catch (error) {
      throwIfAborted(signal)
      const wait = RETRY_WAITS_MS[attempt]
      if (wait === undefined) {
        throw new Error(
          `couldn't reach Deepgram (${errorText(error)}); check the network and run again`
        )
      }
      await sleep(wait, signal)
      continue
    }
    if (res.ok) return res.json()
    const body = await res.text().catch(() => '')
    const wait = RETRY_WAITS_MS[attempt]
    if ((res.status === 429 || res.status >= 500) && wait !== undefined) {
      await sleep(wait, signal)
      continue
    }
    throw new Error(deepgramError(res.status, body))
  }
}

/** Deepgram's error bodies come in a legacy and a modern shape. */
const refusal = z.object({
  err_msg: z.string().optional(),
  message: z.string().optional(),
  reason: z.string().optional(),
})

/** Deepgram's own words for a refusal, plus what to do about it. */
export function deepgramError(status: number, body: string): string {
  let detail = body.slice(0, 300)
  try {
    const json: unknown = JSON.parse(body)
    const said = refusal.safeParse(json)
    if (said.success) {
      const msg = said.data.err_msg ?? said.data.message ?? said.data.reason
      if (msg) detail = msg
    }
  } catch {
    // not JSON: the raw text is the detail
  }
  const fix =
    status === 401 || status === 403
      ? ' — the key or token was refused; mint a fresh key with `keys` (provider deepgram) or check DEEPGRAM_API_KEY'
      : status === 402
        ? ' — the Deepgram project is out of credit'
        : status === 400
          ? ' — Deepgram rejected the request (an unsupported language/model pair, or too many keyterms?)'
          : ''
  return `Deepgram answered ${status}: ${detail}${fix}`
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(signal.reason instanceof Error ? signal.reason : new Error('cancelled'))
      },
      { once: true }
    )
  })
}

/** Deepgram's short-lived token (a JWT, Bearer scheme) and how long it lasts. */
export const deepgramGrantSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().optional(),
})

/**
 * Server side: trade the long-lived key for a token a browser may hold
 * (`POST /v1/auth/grant`, up to 3600 s, default here 60). Exported from the
 * node entry; it lives here only because it is plain fetch.
 */
export async function mintDeepgramToken(
  apiKey: string,
  opts: { ttlSeconds?: number; fetch?: FetchLike; signal?: AbortSignal } = {}
): Promise<{ token: string; expiresIn: number }> {
  const ttl = Math.min(3600, Math.max(1, Math.round(opts.ttlSeconds ?? 60)))
  const doFetch: FetchLike = opts.fetch ?? fetch
  const res = await doFetch(DEEPGRAM_GRANT_URL, {
    method: 'POST',
    headers: { Authorization: `Token ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ttl_seconds: ttl }),
    signal: opts.signal,
  })
  if (!res.ok) throw new Error(deepgramError(res.status, await res.text().catch(() => '')))
  const grant = deepgramGrantSchema.parse(await res.json())
  return { token: grant.access_token, expiresIn: grant.expires_in ?? ttl }
}
