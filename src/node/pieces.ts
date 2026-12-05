import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { z } from 'zod'
import { channelsSpec, mixDown } from '../channels.js'
import type { DeepgramHeard } from '../deepgram.js'
import { distillWith } from '../distill.js'
import { readRecordingJson } from '../read.js'
import { buildRecordingJson } from '../report.js'
import type { Recording, Session, TranscriptSegment } from '../types.js'
import { cacheDir } from './cache.js'
import { PACKAGE_ROOT } from './env.js'
import {
  channelsOfflineError,
  deepgramRequest,
  fileDeepgramTranscriber,
  type DistillFilesOptions,
  type FileTranscriber,
} from './distill.js'
import { MissingDependencyError, UsageError, VtpError } from './errors.js'
import { EMBEDDING_MODEL, offlinePaths } from './offline/catalog.js'
import { voiceEmbeddings } from './offline/diarize-core.js'
import { enforceOffline } from './offline/guard.js'
import { localTranscriber, type LocalTranscriber } from './offline/transcriber.js'
import { nodePlatform, type NodeClip } from './platform.js'

/**
 * A recording that arrives in pieces (a recorder writing three-minute files
 * while it records) is worked on piece by piece as each one closes: `warmPiece`
 * does everything a piece needs (its transcript, its keyframes, a voiceprint
 * of every voice in it) and keeps the result here, so the run at the end
 * (`distillContinuous`) only lays the pieces end to end.
 *
 * The piece cache is a folder per piece and settings: `recording.json` (the
 * format's own take, read back with readRecordingJson), `frames/`, and
 * `piece.json` (what only the joining needs: voices, voiceprints, cost).
 */

export const PIECE_FORMAT = 'vtp-piece/1'
/** Voiceprints come from this much of a voice's speech at most. */
const PRINT_MAX_MS = 60000
/** Less speech than this makes no voiceprint worth comparing. */
const PRINT_MIN_MS = 500
/** Bytes sampled from each of a piece's start, middle and end for its identity. */
const SAMPLE_BYTES = 1 << 20

/** What a piece needs to be heard and seen the same way the final run will. */
export type PieceOptions = Pick<
  DistillFilesOptions,
  | 'transcribe'
  | 'frames'
  | 'offline'
  | 'transcriber'
  | 'deepgram'
  | 'channels'
  | 'cache'
  | 'crop'
  | 'signal'
  | 'onProgress'
>

const voiceSchema = z.object({
  /** The id its lines carry in this piece. */
  id: z.number().int(),
  /** 0-based channel it was heard on; absent: the mix. */
  channel: z.number().int().optional(),
  /** A named channel's voice. */
  name: z.string().optional(),
  talkMs: z.number(),
  /** WeSpeaker voiceprint, unit length; absent when there was too little speech or no model. */
  print: z.array(z.number()).optional(),
})
export type PieceVoice = z.infer<typeof voiceSchema>

const recordSchema = z.object({
  format: z.literal(PIECE_FORMAT),
  key: z.string(),
  /** The file as it was when warmed. */
  source: z.string(),
  durationMs: z.number(),
  hasVideo: z.boolean(),
  voices: z.array(voiceSchema),
  /** Whether unnamed voices could be fingerprinted (the WeSpeaker model and sherpa-onnx-node were there). */
  prints: z.enum(['made', 'unavailable', 'none']),
  /** Deepgram audio billed when this piece was heard, ms (0 from a cache or offline). */
  billedMs: z.number(),
  fromTranscriptCache: z.boolean(),
  bleedWords: z.number().optional(),
  requestId: z.string().optional(),
  wallMs: z.number(),
  madeAt: z.number(),
})
export type PieceRecord = z.infer<typeof recordSchema>

export interface Piece {
  /** The cache folder holding recording.json, frames/ and piece.json. */
  dir: string
  record: PieceRecord
  session: Session
  take: Recording
  /** True when this call found it already done. */
  cached: boolean
}

/** sha256 of a file's size and a megabyte from its start, middle and end: who it is without reading all of it. */
export function quickHash(path: string): string {
  const hash = createHash('sha256')
  const fd = openSync(path, 'r')
  try {
    const size = fstatSync(fd).size
    hash.update(`${size}\n`)
    const buf = Buffer.alloc(SAMPLE_BYTES)
    for (const at of [
      0,
      Math.max(0, Math.floor(size / 2) - SAMPLE_BYTES / 2),
      Math.max(0, size - SAMPLE_BYTES),
    ]) {
      const n = readSync(fd, buf, 0, Math.min(SAMPLE_BYTES, size), at)
      hash.update(buf.subarray(0, n))
    }
  } finally {
    closeSync(fd)
  }
  return hash.digest('hex')
}

/** This package's version: a piece made by another version is made again (the mapping may have changed). */
const VERSION = (() => {
  try {
    const pkg = z
      .object({ version: z.string() })
      .safeParse(JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8')))
    return pkg.success ? pkg.data.version : 'unknown'
  } catch {
    return 'unknown'
  }
})()

/** Everything that changes what a piece's work produces. */
export function pieceSettings(opts: PieceOptions): string {
  const transcribe = opts.transcribe ?? true
  const offline = opts.offline
  return JSON.stringify({
    format: PIECE_FORMAT,
    version: VERSION,
    transcribe,
    engine: !transcribe
      ? null
      : offline
        ? {
            offline: typeof offline === 'object' ? offline : true,
            given: opts.transcriber?.id ?? null,
          }
        : deepgramRequest(opts),
    channels: opts.channels ? channelsSpec(opts.channels) : null,
    frames: opts.frames ?? true,
    crop: opts.crop ?? null,
    prints: EMBEDDING_MODEL.sha256,
  })
}

export function piecesDir(env?: NodeJS.ProcessEnv): string {
  return join(cacheDir(env), 'pieces')
}

function readPiece(dir: string): Omit<Piece, 'cached'> | null {
  try {
    const record = recordSchema.parse(JSON.parse(readFileSync(join(dir, 'piece.json'), 'utf8')))
    const read = readRecordingJson(readFileSync(join(dir, 'recording.json'), 'utf8'))
    if (!read) return null
    for (const f of read.recording.meta.frames) if (!existsSync(join(dir, f.file))) return null
    return { dir, record, session: read.session, take: read.recording }
  } catch {
    return null
  }
}

/** The piece's work, from the cache when it's been done with these settings, else done now and kept. */
export async function processPiece(path: string, opts: PieceOptions): Promise<Piece> {
  const abs = resolve(path)
  if (!existsSync(abs) || !statSync(abs).isFile()) {
    throw new UsageError(`no such file: ${path}`, 'check the path; quote it if it has spaces')
  }
  if (opts.offline && opts.channels && (opts.transcribe ?? true)) throw channelsOfflineError()
  const key = createHash('sha256')
    .update(`${quickHash(abs)}\n${pieceSettings(opts)}`)
    .digest('hex')
  const dir = join(piecesDir(), key)
  if (opts.cache ?? true) {
    const hit = readPiece(dir)
    if (hit) return { ...hit, cached: true }
  }

  const offline = Boolean(opts.offline)
  const transcribe = opts.transcribe ?? true
  const own: LocalTranscriber | undefined =
    transcribe && offline && !opts.transcriber
      ? localTranscriber({
          ...(typeof opts.offline === 'object' ? opts.offline : {}),
          cache: opts.cache ?? true,
        })
      : undefined
  const release = offline ? enforceOffline() : null
  try {
    return { ...(await makePiece(abs, key, dir, opts, opts.transcriber ?? own)), cached: false }
  } finally {
    await own?.close()
    release?.()
  }
}

async function makePiece(
  path: string,
  key: string,
  dir: string,
  opts: PieceOptions,
  given: FileTranscriber | undefined
): Promise<Omit<Piece, 'cached'>> {
  const started = Date.now()
  const transcribe = opts.transcribe ?? true
  const frames = opts.frames ?? true
  let heard: DeepgramHeard | undefined
  const transcriber =
    transcribe && given
      ? given
      : transcribe
        ? fileDeepgramTranscriber(opts, (h) => (heard = h))
        : undefined

  // The sound the transcriber heard stays here for the voiceprints; sheets wait for the joined run.
  let mono: Float32Array | null = null
  let channels: Float32Array[] | null = null
  const base = nodePlatform({
    frames,
    prefetchHash: transcribe && (opts.cache ?? true),
    ...(opts.signal ? { signal: opts.signal } : {}),
    onActivity: (a) => opts.onProgress?.(a),
  })
  const platform: typeof base = {
    ...base,
    decodeAudio: async (clip, signal) => (mono = await base.decodeAudio(clip, signal)),
    decodeChannels: async (clip, count, signal) =>
      (channels = (await base.decodeChannels?.(clip, count, signal)) ?? null),
    makeGrids: async () => [],
  }
  const clip: NodeClip = { path, ...(opts.crop ? { crop: opts.crop } : {}) }
  const result = await distillWith([clip], platform, {
    title: basename(path),
    ...(transcriber ? { transcriber } : {}),
    keyframes: frames,
    ...(opts.signal ? { signal: opts.signal } : {}),
    onProgress: (stage) => opts.onProgress?.({ kind: 'stage', stage }),
  })
  const take = result.takes[0]
  if (!take) throw new VtpError(`${path} produced no take`)
  const probe = await base.probe(clip, opts.signal)

  // Voices as the surviving lines carry them, with the channel each was heard on.
  const byId = new Map((heard?.voices ?? []).map((v) => [v.id, v]))
  let voices: PieceVoice[] = (take.meta.speakers ?? []).map((s) => {
    const v = byId.get(s.id)
    return {
      id: s.id,
      ...(v ? { channel: v.channel } : {}),
      ...(v?.name ? { name: v.name } : {}),
      talkMs: s.talkMs ?? 0,
    }
  })
  let prints: PieceRecord['prints'] = 'none'
  const unnamed = voices.filter((v) => !v.name)
  if (unnamed.length) {
    const sound = (channel: number | undefined): Float32Array | null =>
      channel === undefined
        ? (mono ?? (channels ? mixDown(channels) : null))
        : (channels?.[channel] ?? null)
    try {
      const made = await voicePrints(unnamed, take.meta.transcript, sound)
      voices = voices.map((v) => made.get(v.id) ?? v)
      prints = 'made'
    } catch (error) {
      if (!(error instanceof MissingDependencyError)) throw error
      prints = 'unavailable'
    }
  }
  mono = null
  channels = null

  // Written whole into a scratch folder, then renamed into place: a reader never sees half a piece.
  const tmp = `${dir}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  mkdirSync(join(tmp, 'frames'), { recursive: true })
  for (const file of result.files) {
    if (!file.path.startsWith('rec-01/frames/')) continue
    writeFileSync(
      join(tmp, file.path.slice('rec-01/'.length)),
      new Uint8Array(await file.blob.arrayBuffer())
    )
  }
  writeFileSync(join(tmp, 'recording.json'), buildRecordingJson(result.session, take))
  const record: PieceRecord = {
    format: PIECE_FORMAT,
    key,
    source: path,
    durationMs: take.meta.durationMs,
    hasVideo: probe.hasVideo,
    voices,
    prints,
    billedMs: heard && !heard.fromCache ? heard.billedMs : 0,
    fromTranscriptCache: Boolean(heard?.fromCache ?? given?.heard?.(1)?.fromCache),
    ...(heard?.bleedWords ? { bleedWords: heard.bleedWords } : {}),
    ...(take.meta.transcriberRequestId ? { requestId: take.meta.transcriberRequestId } : {}),
    wallMs: Date.now() - started,
    madeAt: Date.now(),
  }
  writeFileSync(join(tmp, 'piece.json'), JSON.stringify(record))
  mkdirSync(dirname(dir), { recursive: true })
  rmSync(dir, { recursive: true, force: true })
  try {
    renameSync(tmp, dir)
  } catch {
    // Another run finished the same piece first: theirs stands.
    rmSync(tmp, { recursive: true, force: true })
  }
  const read = readPiece(dir)
  if (!read) throw new VtpError(`the piece cache at ${dir} couldn't be read back`)
  return read
}

/** A voiceprint per voice, from up to a minute of its own lines on its own channel. */
async function voicePrints(
  voices: PieceVoice[],
  lines: TranscriptSegment[],
  sound: (channel: number | undefined) => Float32Array | null
): Promise<Map<number, PieceVoice>> {
  const model = offlinePaths().embedding
  if (!existsSync(model)) {
    throw new MissingDependencyError(
      `the voiceprint model isn't downloaded (${model})`,
      'run `vtp offline setup` once; it downloads the speaker model'
    )
  }
  const rate = 16000
  const clips: { voice: PieceVoice; audio: Float32Array }[] = []
  for (const voice of voices) {
    const pcm = sound(voice.channel)
    if (!pcm) continue
    const parts: Float32Array[] = []
    let ms = 0
    for (const line of lines) {
      if (line.speaker !== voice.id || !line.d || ms >= PRINT_MAX_MS) continue
      const take = Math.min(line.d, PRINT_MAX_MS - ms)
      const from = Math.floor((line.t / 1000) * rate)
      const to = Math.min(pcm.length, from + Math.floor((take / 1000) * rate))
      if (to > from) {
        parts.push(pcm.subarray(from, to))
        ms += ((to - from) / rate) * 1000
      }
    }
    if (ms < PRINT_MIN_MS) continue
    const audio = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
    let at = 0
    for (const p of parts) {
      audio.set(p, at)
      at += p.length
    }
    clips.push({ voice, audio })
  }
  const out = new Map<number, PieceVoice>()
  if (!clips.length) return out
  const vectors = await voiceEmbeddings(
    model,
    clips.map((c) => c.audio)
  )
  clips.forEach(({ voice }, i) => {
    const v = vectors[i]
    if (v?.length)
      out.set(voice.id, { ...voice, print: Array.from(v, (x) => Math.round(x * 1e5) / 1e5) })
  })
  return out
}

export interface WarmResult {
  ok: true
  piece: string
  /** The piece cache entry's key. */
  key: string
  /** It was already warm (nothing done this time). */
  already: boolean
  durationMs: number
  lines: number
  frames: number
  speakers: number
  /** Deepgram audio billed by this call, minutes. */
  billedMinutes: number
  /** Voices fingerprinted for matching across pieces: made, unavailable (no model), none (no unnamed voices). */
  prints: PieceRecord['prints']
  wallMs: number
}

/** Do a piece's work now so the final run doesn't have to. Idempotent. */
export async function warmPiece(path: string, opts: PieceOptions): Promise<WarmResult> {
  const started = Date.now()
  const piece = await processPiece(path, opts)
  const billed = piece.cached ? 0 : piece.record.billedMs
  return {
    ok: true,
    piece: resolve(path),
    key: piece.record.key,
    already: piece.cached,
    durationMs: piece.record.durationMs,
    lines: piece.take.meta.transcript.length,
    frames: piece.take.meta.frames.length,
    speakers: piece.take.meta.speakers?.length ?? 0,
    billedMinutes: Math.round((billed / 60000) * 100) / 100,
    prints: piece.record.prints,
    wallMs: Date.now() - started,
  }
}
