import { z } from 'zod'
import { cleanKeyterms, linesFromWords, matchKeytermCase } from '../../deepgram.js'
import type { Transcriber } from '../../distill.js'
import { speakerStats } from '../../speakers.js'
import { readCached, transcriptKey, writeCached } from '../cache.js'
import { MissingDependencyError } from '../errors.js'
import {
  DEFAULT_WHISPER_MODEL,
  diarizerModelsPresent,
  offlinePaths,
  WHISPER_CPP_VERSION,
  WHISPER_MODELS,
  type OfflinePaths,
  type WhisperModel,
} from './catalog.js'
import { assignSpeakers, diarize, DIARIZE_THRESHOLD, type Turn } from './diarize.js'
import { DIARIZE_WINDOW_SHIFT } from './diarize-core.js'
import {
  chunkBounds,
  ENGINE_HINT,
  whisperResponseSchema,
  WhisperEngine,
  wordsFromWhisper,
  type WhisperResponse,
} from './whisper.js'

/**
 * The offline `Transcriber`: whisper.cpp on this machine's GPU for the words,
 * a local diarizer on its CPU for the voices, both at once, and the answer
 * cached by content hash like Deepgram's. One instance serves a whole batch:
 * the engine starts on the first take that needs it and stays loaded until
 * `close()`.
 */

export const LOCAL_TRANSCRIBER_ID = 'whisper.cpp'

/** Said in the report when no diarizer ran. */
export const NOT_SEPARATED = 'speakers not separated (offline)'

export interface LocalTranscriberOptions {
  /** Default large-v3. */
  model?: WhisperModel
  /** 'auto' (default) or a language code; BCP-47 regions are dropped (en-US → en), 'multi' means auto. */
  language?: string
  /** Names and jargon, passed to Whisper as its initial prompt and used to fix casing. */
  terms?: string[]
  /** Tell voices apart with the local diarizer. Default true. */
  speakers?: boolean
  /** Reuse an earlier answer for the same file and settings. Default true. */
  cache?: boolean
  paths?: OfflinePaths
  /** Beam width (default 5). */
  beamSize?: number
  /** Engine stderr lines (model load, CUDA). */
  onLog?: (line: string) => void
  /** The engine started (once per batch), with whether it found the GPU. */
  onEngine?: (info: { model: WhisperModel; gpu: boolean; loadMs: number }) => void
}

export interface LocalHeardInfo {
  fromCache: boolean
  /** The language Whisper heard (its full name, "english"), per chunk where it changed. */
  languages: string[]
  speakersSeparated: boolean
}

export interface LocalTranscriber extends Transcriber {
  /** What the last run of each clip found, by clip index. */
  heard(clipIndex: number): LocalHeardInfo | undefined
  /** Stop the engine. Safe to call more than once, and when it never started. */
  close(): Promise<void>
}

/** What the cache keeps: the engine's raw answers and the diarizer's turns, so better mapping applies later. */
const cachedSchema = z.object({
  chunks: z.array(z.object({ offsetSec: z.number(), raw: whisperResponseSchema })),
  turns: z
    .array(z.object({ start: z.number(), end: z.number(), speaker: z.number().int() }))
    .nullable(),
})
type Cached = z.infer<typeof cachedSchema>

/** BCP-47 down to what Whisper takes. */
export function whisperLanguage(tag: string | undefined): string {
  if (!tag || tag === 'multi' || tag === 'auto') return 'auto'
  return (tag.split('-')[0] ?? tag).toLowerCase()
}

/** Whisper's initial prompt from the caller's terms: a short glossary, within its 224-token window. */
export function promptFromTerms(terms: string[] | undefined): string | undefined {
  const clean = cleanKeyterms(terms)
  if (!clean.length) return undefined
  let out = ''
  for (const t of clean) {
    const next = out ? `${out}, ${t}` : t
    if (next.length > 600) break
    out = next
  }
  return `${out}.`
}

/** The words and voices of a take, from the engine's chunks and the diarizer's turns. Pure. */
export function heardFromCached(
  cached: Cached,
  opts: { terms?: string[] } = {}
): { segments: ReturnType<typeof linesFromWords>; languages: string[] } {
  let words = cached.chunks.flatMap((c) => wordsFromWhisper(c.raw, c.offsetSec))
  if (cached.turns?.length) words = assignSpeakers(words, cached.turns)
  const segments = linesFromWords(words).map((seg) =>
    opts.terms?.length ? { ...seg, text: matchKeytermCase(seg.text, opts.terms) } : seg
  )
  const languages: string[] = []
  for (const c of cached.chunks) {
    const lang = c.raw.language
    if (lang && languages[languages.length - 1] !== lang) languages.push(lang)
  }
  return { segments, languages }
}

export function localTranscriber(opts: LocalTranscriberOptions = {}): LocalTranscriber {
  const paths = opts.paths ?? offlinePaths()
  const model = opts.model ?? DEFAULT_WHISPER_MODEL
  const language = whisperLanguage(opts.language)
  const prompt = promptFromTerms(opts.terms)
  const wantSpeakers = opts.speakers ?? true
  const beamSize = opts.beamSize ?? 5
  const useCache = opts.cache ?? true
  const info = WHISPER_MODELS[model]
  const request = JSON.stringify({
    engine: `whisper.cpp ${WHISPER_CPP_VERSION}`,
    model,
    sha: info.sha256,
    language,
    prompt: prompt ?? '',
    beamSize,
    vad: true,
    speakers: wantSpeakers ? { threshold: DIARIZE_THRESHOLD, shift: DIARIZE_WINDOW_SHIFT } : false,
  })
  const heardBy = new Map<number, LocalHeardInfo>()
  let engine: Promise<WhisperEngine> | null = null

  const startEngine = (signal?: AbortSignal): Promise<WhisperEngine> => {
    engine ??= (async () => {
      const started = Date.now()
      const e = await WhisperEngine.start({
        server: paths.server,
        model: paths.whisper(model),
        vad: paths.vad,
        beamSize,
        ...(opts.onLog ? { onLog: opts.onLog } : {}),
        ...(signal ? { signal } : {}),
      })
      opts.onEngine?.({ model, gpu: e.onGpu(), loadMs: Date.now() - started })
      return e
    })().catch((error: unknown) => {
      engine = null
      throw error
    })
    return engine
  }

  const labelFor = (separated: boolean, languages: string[]) =>
    `${info.label} via whisper.cpp on this machine (offline)${languages.length ? `, heard as ${languages.join(' then ')}` : ''}, ${separated ? 'voices told apart by a local diarizer (pyannote 3.0 + WeSpeaker)' : NOT_SEPARATED}`

  return {
    id: LOCAL_TRANSCRIBER_ID,
    label: `${info.label} via whisper.cpp (offline)`,
    heard: (i) => heardBy.get(i),
    close: async () => {
      const e = engine
      engine = null
      if (e) await (await e.catch(() => null))?.close()
    },
    run: async (audio, ctx) => {
      const hash = ctx.clip?.hash
      const key = hash ? transcriptKey(hash, request) : undefined
      let cached: Cached | null = null
      let fromCache = false
      if (useCache && key) {
        const hit = cachedSchema.safeParse(readCached(key, undefined, 'offline'))
        if (hit.success) {
          cached = hit.data
          fromCache = true
        }
      }
      if (!cached) {
        const canDiarize = wantSpeakers && diarizerModelsPresent(paths)
        if (wantSpeakers && !canDiarize) {
          throw new MissingDependencyError(
            "the local diarizer's models aren't downloaded",
            `${ENGINE_HINT}; or pass --no-speakers`
          )
        }
        const voices: Promise<Turn[] | null> = canDiarize
          ? diarize(audio, {
              segmentation: paths.segmentation,
              embedding: paths.embedding,
              ...(ctx.signal ? { signal: ctx.signal } : {}),
            })
          : Promise.resolve(null)
        // A diarizer failure costs the take its voices, not its words: caught here, reported in the label.
        let diarizeFailed: string | undefined
        const turnsOrNull = voices.catch((error: unknown) => {
          if (ctx.signal?.aborted) throw error
          diarizeFailed = error instanceof Error ? error.message : String(error)
          opts.onLog?.(`diarizer failed, continuing without voices: ${diarizeFailed}`)
          return null
        })
        let e = await startEngine(ctx.signal)
        // The engine died on an earlier file (out of memory, a driver reset): start a fresh one.
        if (!e.alive) {
          engine = null
          e = await startEngine(ctx.signal)
        }
        const bounds = chunkBounds(audio, ctx.sampleRate)
        const chunks: Cached['chunks'] = []
        for (let i = 0; i + 1 < bounds.length; i++) {
          const from = bounds[i] ?? 0
          const to = bounds[i + 1] ?? audio.length
          const raw: WhisperResponse = await e.transcribe(audio.subarray(from, to), {
            language,
            ...(prompt ? { prompt } : {}),
            ...(ctx.signal ? { signal: ctx.signal } : {}),
          })
          chunks.push({ offsetSec: from / ctx.sampleRate, raw })
          ctx.onProgress(((i + 1) / (bounds.length - 1)) * (canDiarize ? 0.95 : 1))
        }
        cached = { chunks, turns: await turnsOrNull }
        // Never cache a failed diarization under a key that asked for voices.
        if (key && !diarizeFailed) writeCached(key, cached, undefined, 'offline')
      }
      const { segments, languages } = heardFromCached(cached, opts)
      const separated = cached.turns !== null
      if (ctx.clip)
        heardBy.set(ctx.clip.index, { fromCache, languages, speakersSeparated: separated })
      ctx.onProgress(1)
      return {
        segments,
        label: labelFor(separated, languages),
        ...(separated ? { speakers: speakerStats(segments) } : {}),
      }
    },
  }
}
