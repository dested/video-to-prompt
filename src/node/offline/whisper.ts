import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { cpus } from 'node:os'
import { z } from 'zod'
import { SAMPLE_RATE, encodeWav } from '../../audio.js'
import { throwIfAborted } from '../../cancel.js'
import type { DeepgramWord } from '../../deepgram.js'
import { MissingDependencyError, VtpError } from '../errors.js'
import { offlineChildEnv } from './guard.js'

/**
 * whisper.cpp's server, started once and kept: the model loads onto the GPU a
 * single time and every take of every file in a run goes through it. It binds
 * 127.0.0.1 only, on a free port, and lives exactly as long as the run.
 */

// ── the server's answer ──────────────────────────────────────────────────

const whisperToken = z.object({
  word: z.string(),
  start: z.number().optional(),
  end: z.number().optional(),
  probability: z.number().optional(),
})

const whisperSegment = z.object({
  id: z.number().optional(),
  text: z.string(),
  start: z.number().optional(),
  end: z.number().optional(),
  words: z.array(whisperToken).optional(),
  avg_logprob: z.number().optional(),
  no_speech_prob: z.number().optional(),
})

export const whisperResponseSchema = z.object({
  language: z.string().optional(),
  duration: z.number().optional(),
  text: z.string().optional(),
  segments: z.array(whisperSegment).default([]),
})

export type WhisperResponse = z.infer<typeof whisperResponseSchema>
export type WhisperSegment = z.infer<typeof whisperSegment>

const whisperError = z.object({ error: z.string() })

// ── tokens → words ───────────────────────────────────────────────────────

/** Whisper's annotations for what isn't speech: [Music], (laughs), ♪ ♪. */
const NON_SPEECH = /^[\s\p{P}♪♫🎵🎶]*$|^\s*[[(][^\])]*[\])]\s*$/u

/** Whisper's own "this was probably nothing" rule (no_speech_prob over 0.6 with a weak decode). */
function probablyNothing(seg: WhisperSegment): boolean {
  return (seg.no_speech_prob ?? 0) > 0.6 && (seg.avg_logprob ?? 0) < -1
}

/**
 * The same text three or more times running is the decoder stuck in a loop
 * (Whisper's best-known failure on long, messy audio): keep the first.
 */
export function dropLoops(segments: WhisperSegment[]): WhisperSegment[] {
  const out: WhisperSegment[] = []
  let runText = ''
  let run = 0
  for (const seg of segments) {
    const text = seg.text.trim().toLowerCase()
    if (text && text === runText) {
      run++
      if (run >= 2) continue
    } else {
      runText = text
      run = 0
    }
    out.push(seg)
  }
  return out
}

/**
 * Segments into words with times (seconds, on the take's clock once
 * `offsetSec` is added). The server reports sub-word tokens; a token that
 * starts with a space starts a word, anything else (a suffix, a comma) joins
 * the word before it. Token times outside their segment are pulled inside it;
 * a segment with no usable token times spreads its words over its span.
 */
export function wordsFromWhisper(res: WhisperResponse, offsetSec = 0): DeepgramWord[] {
  const words: DeepgramWord[] = []
  for (const seg of dropLoops(res.segments)) {
    if (probablyNothing(seg) || NON_SPEECH.test(seg.text)) continue
    const s0 = seg.start ?? 0
    const s1 = Math.max(s0, seg.end ?? s0)
    const mine: { text: string; start?: number; end?: number }[] = []
    for (const tok of seg.words ?? []) {
      if (/^\[_[A-Z]+_?\d*\]$|^<\|.*\|>$/.test(tok.word.trim())) continue
      const startsWord = /^\s/.test(tok.word) || !mine.length
      const start = tok.start !== undefined && tok.start >= 0 ? tok.start : undefined
      const end = tok.end !== undefined && tok.end >= 0 ? tok.end : undefined
      if (startsWord) {
        mine.push({
          text: tok.word.trim(),
          ...(start !== undefined ? { start } : {}),
          ...(end !== undefined ? { end } : {}),
        })
      } else {
        const last = mine[mine.length - 1]
        if (!last) continue
        last.text += tok.word
        if (end !== undefined) last.end = end
        if (last.start === undefined && start !== undefined) last.start = start
      }
    }
    const kept = mine.filter((w) => /[\p{L}\p{N}]/u.test(w.text))
    if (!kept.length) {
      // No tokens reported: the segment's text, spread evenly.
      const parts = seg.text.trim().split(/\s+/).filter(Boolean)
      parts.forEach((p, i) =>
        kept.push({
          text: p,
          start: s0 + ((s1 - s0) * i) / parts.length,
          end: s0 + ((s1 - s0) * (i + 1)) / parts.length,
        })
      )
    }
    const timed = kept.every((w) => w.start !== undefined)
    kept.forEach((w, i) => {
      let start = timed && w.start !== undefined ? w.start : s0 + ((s1 - s0) * i) / kept.length
      let end = timed && w.end !== undefined ? w.end : s0 + ((s1 - s0) * (i + 1)) / kept.length
      start = Math.min(Math.max(start, s0), s1)
      end = Math.min(Math.max(end, start), s1)
      const text = w.text.trim()
      if (!text) return
      words.push({
        word: text,
        punctuated_word: text,
        start: start + offsetSec,
        end: end + offsetSec,
      })
    })
  }
  // Monotonic: a word never starts before the one before it.
  for (let i = 1; i < words.length; i++) {
    const prev = words[i - 1]
    const w = words[i]
    if (prev && w && w.start < prev.start) {
      w.start = prev.start
      if (w.end < w.start) w.end = w.start
    }
  }
  return words
}

// ── chunking ─────────────────────────────────────────────────────────────

/** A chunk is about this long; an hour-long stream becomes six requests, each a progress step. */
export const CHUNK_SEC = 600
/** Look this far either side of each cut for the quietest second. */
const SEARCH_SEC = 30

/**
 * Where to cut a long take: near every CHUNK_SEC, at the quietest second
 * within ±SEARCH_SEC, so a cut lands between words rather than through one.
 * Returns sample offsets, starting with 0 and ending with the length.
 */
export function chunkBounds(
  audio: Float32Array,
  sampleRate = SAMPLE_RATE,
  chunkSec = CHUNK_SEC
): number[] {
  const total = audio.length
  const step = Math.round(chunkSec * sampleRate)
  if (total <= step * 1.25) return [0, total]
  const win = Math.round(sampleRate / 4)
  const bounds = [0]
  let at = step
  while (at < total - step / 4) {
    const lo = Math.max((bounds[bounds.length - 1] ?? 0) + win, at - SEARCH_SEC * sampleRate)
    const hi = Math.min(total - win, at + SEARCH_SEC * sampleRate)
    let best = at
    let bestEnergy = Infinity
    for (let s = lo; s + win <= hi; s += win) {
      let e = 0
      for (let i = s; i < s + win; i++) {
        const v = audio[i] ?? 0
        e += v * v
      }
      if (e < bestEnergy) {
        bestEnergy = e
        best = s + Math.round(win / 2)
      }
    }
    bounds.push(best)
    at = best + step
  }
  bounds.push(total)
  return bounds
}

// ── the server ───────────────────────────────────────────────────────────

export interface WhisperEngineOptions {
  /** The whisper-server binary. */
  server: string
  /** A ggml model file. */
  model: string
  /** Silero VAD model; strongly advised (Whisper invents words over music and silence without it). */
  vad?: string
  /** CPU threads for what runs off the GPU. Default: half the cores, at most 8. */
  threads?: number
  /** Beam width. Default 5 (as OpenAI's reference decoder): slower than greedy, fewer wrong words. */
  beamSize?: number
  /** Called with each line the server writes to stderr (model load, CUDA device…). */
  onLog?: (line: string) => void
  signal?: AbortSignal
  /** How long the model may take to load. Default 180 s. */
  loadTimeoutMs?: number
}

export interface WhisperRequest {
  /** 'auto' or a Whisper language code ('en', 'es'…). */
  language: string
  /** Initial prompt: names and jargon to spell right. */
  prompt?: string
  signal?: AbortSignal
}

export const ENGINE_HINT =
  'run `vtp offline setup` (builds whisper.cpp with CUDA and downloads the model), then `vtp doctor --offline`'

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(() => (port ? resolve(port) : reject(new Error('no free port on 127.0.0.1'))))
    })
  })
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export class WhisperEngine {
  /** Lines the server wrote while loading: the CUDA device, the model's size, any error. */
  readonly log: string[] = []
  private exited: { code: number | null; signal: string | null } | null = null

  private constructor(
    private readonly child: ChildProcess,
    readonly url: string,
    readonly onGpu: () => boolean
  ) {}

  static async start(opts: WhisperEngineOptions): Promise<WhisperEngine> {
    if (!existsSync(opts.server)) {
      throw new MissingDependencyError(
        `the offline engine isn't built (${opts.server})`,
        ENGINE_HINT
      )
    }
    if (!existsSync(opts.model)) {
      throw new MissingDependencyError(
        `the Whisper model isn't downloaded (${opts.model})`,
        ENGINE_HINT
      )
    }
    let lastError: unknown
    for (let attempt = 0; attempt < 3; attempt++) {
      throwIfAborted(opts.signal)
      const port = await freePort()
      try {
        return await WhisperEngine.launch(opts, port)
      } catch (error) {
        lastError = error
        // Lost the port to someone else between choosing and binding: try another. Anything else is real.
        if (!(error instanceof VtpError && /bind/i.test(error.message))) throw error
      }
    }
    throw lastError
  }

  private static async launch(opts: WhisperEngineOptions, port: number): Promise<WhisperEngine> {
    const threads = opts.threads ?? Math.max(1, Math.min(8, Math.floor(cpus().length / 2)))
    const args = [
      '-m',
      opts.model,
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
      '-t',
      String(threads),
      '-bs',
      String(opts.beamSize ?? 5),
      '-fa',
      '-sns',
      '-nlp',
      '-l',
      'auto',
      ...(opts.vad ? ['--vad', '-vm', opts.vad] : []),
    ]
    const child = spawn(opts.server, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: offlineChildEnv(),
      windowsHide: true,
    })
    const engine: WhisperEngine = new WhisperEngine(
      child,
      `http://127.0.0.1:${port}`,
      (): boolean =>
        engine.log.some(
          (l: string) =>
            /CUDA|cuBLAS|ggml_cuda_init: found [1-9]/i.test(l) && !/no CUDA devices/i.test(l)
        )
    )
    const take = (chunk: Buffer | string) => {
      for (const line of String(chunk).split(/\r?\n/)) {
        if (!line.trim()) continue
        engine.log.push(line)
        if (engine.log.length > 400) engine.log.splice(0, engine.log.length - 400)
        opts.onLog?.(line)
      }
    }
    child.stderr?.on('data', take)
    child.stdout?.on('data', take)
    const spawnFailed = new Promise<never>((_, reject) => {
      child.on('error', (error: NodeJS.ErrnoException) =>
        reject(
          error.code === 'ENOENT' || error.code === 'EACCES'
            ? new MissingDependencyError(
                `can't run the offline engine ${opts.server} (${error.code})`,
                ENGINE_HINT
              )
            : error
        )
      )
    })
    child.on('exit', (code, signal) => {
      engine.exited = { code, signal }
    })
    const onAbort = () => child.kill('SIGKILL')
    opts.signal?.addEventListener('abort', onAbort, { once: true })
    try {
      await Promise.race([
        engine.waitReady(opts.loadTimeoutMs ?? 180_000, opts.signal),
        spawnFailed,
      ])
    } catch (error) {
      child.kill('SIGKILL')
      throw error
    } finally {
      opts.signal?.removeEventListener('abort', onAbort)
    }
    return engine
  }

  /** The server process is still running. */
  get alive(): boolean {
    return this.exited === null
  }

  private tail(n = 6): string {
    return this.log.slice(-n).join(' | ')
  }

  private async waitReady(timeoutMs: number, signal?: AbortSignal): Promise<void> {
    const until = Date.now() + timeoutMs
    while (Date.now() < until) {
      throwIfAborted(signal)
      if (this.exited) {
        const why = this.tail()
        throw new VtpError(
          `the offline engine stopped while loading (exit ${this.exited.code ?? this.exited.signal})${why ? `: ${why}` : ''}`,
          /bind/i.test(why) ? undefined : `check the model file, then ${ENGINE_HINT}`
        )
      }
      try {
        const res = await fetch(`${this.url}/health`, { signal: AbortSignal.timeout(2000) })
        if (res.ok) return
      } catch {
        // not listening yet
      }
      await sleep(200)
    }
    throw new VtpError(
      `the offline engine didn't load its model within ${Math.round(timeoutMs / 1000)} s: ${this.tail()}`,
      ENGINE_HINT
    )
  }

  /** One take (or one chunk of one) through the model. */
  async transcribe(audio: Float32Array, req: WhisperRequest): Promise<WhisperResponse> {
    throwIfAborted(req.signal)
    if (this.exited)
      throw new VtpError(`the offline engine has stopped: ${this.tail()}`, ENGINE_HINT)
    const form = new FormData()
    form.append('file', encodeWav(audio), 'audio.wav')
    form.append('response_format', 'verbose_json')
    form.append('language', req.language)
    form.append('temperature', '0.0')
    form.append('temperature_inc', '0.2')
    if (req.prompt) form.append('prompt', req.prompt)
    let res: Response
    try {
      res = await fetch(`${this.url}/inference`, { method: 'POST', body: form, signal: req.signal })
    } catch (error) {
      throwIfAborted(req.signal)
      throw new VtpError(
        `the offline engine didn't answer (${error instanceof Error ? error.message : String(error)}): ${this.tail()}`,
        ENGINE_HINT
      )
    }
    const text = await res.text()
    let json: unknown
    try {
      json = JSON.parse(text)
    } catch {
      throw new VtpError(
        `the offline engine answered ${res.status} with something that isn't JSON: ${text.slice(0, 200)}`
      )
    }
    const refused = whisperError.safeParse(json)
    if (!res.ok || refused.success) {
      throw new VtpError(
        `the offline engine refused the audio: ${refused.success ? refused.data.error : `HTTP ${res.status}`}`
      )
    }
    const parsed = whisperResponseSchema.safeParse(json)
    if (!parsed.success) {
      throw new VtpError(
        `the offline engine's answer has an unexpected shape: ${parsed.error.issues[0]?.message ?? ''}`
      )
    }
    return parsed.data
  }

  async close(): Promise<void> {
    if (this.exited) return
    const gone = new Promise<void>((resolve) => this.child.once('exit', () => resolve()))
    this.child.kill('SIGTERM')
    await Promise.race([gone, sleep(3000)])
    if (!this.exited) this.child.kill('SIGKILL')
  }
}
