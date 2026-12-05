import { spawn, type ChildProcess } from 'node:child_process'
import { rmSync, writeFileSync } from 'node:fs'
import type { Readable } from 'node:stream'
import { z } from 'zod'
import { throwIfAborted } from '../cancel.js'
import { candidateTimes } from '../frames.js'
import { holdSize } from '../keeper.js'
import { VSIG_COLS, vsigRows } from '../scroll.js'
import { SIG_COLS, sigRows, signatureFromRgba, type Signature } from '../signature.js'
import type { FrameBox } from '../types.js'
import type { RgbaFrame } from './canvas.js'
import { MissingDependencyError, VtpError } from './errors.js'

/**
 * Everything the node entry reads out of a media file goes through ffmpeg:
 * the probe, the audio, and two passes over the picture. The first pass reads
 * every candidate (one each `stepMs`, the frame on screen at that moment, as
 * the browser's WebCodecs engine picks it) shrunk to the two signature grids;
 * the second, after the Selector has decided, decodes only the keepers at
 * full size. Both passes run the same filter chain, so frame `n` of one is
 * frame `n` of the other, exactly.
 */

const FFMPEG = process.env.VTP_FFMPEG || 'ffmpeg'
const FFPROBE = process.env.VTP_FFPROBE || 'ffprobe'
/** Below this peak the audio is silence; sending it burns a request (the browser's floor). */
const SILENCE_FLOOR = 0.001
const AUDIO_RATE = 16000
/** ffmpeg arguments stay well under the kernel's per-argument limit. */
const MAX_SELECT_CHARS = 60000

const INSTALL_HINT =
  'install ffmpeg (Ubuntu/WSL: `sudo apt install ffmpeg`; macOS: `brew install ffmpeg`; Windows: `winget install Gyan.FFmpeg`), or point VTP_FFMPEG/VTP_FFPROBE at the binaries'

function missing(tool: string): MissingDependencyError {
  return new MissingDependencyError(`${tool} isn't on PATH`, INSTALL_HINT)
}

function launch(cmd: string, args: string[], fds: number): ChildProcess {
  const stdio: ('ignore' | 'pipe')[] = ['pipe', 'pipe', 'pipe']
  for (let i = 3; i < fds; i++) stdio.push('pipe')
  return spawn(cmd, args, { stdio, windowsHide: true })
}

/** Wait for a process; reject with its stderr's tail on a non-zero exit or a missing binary. */
function finished(child: ChildProcess, tool: string, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    let stderr = ''
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (d: string) => {
      stderr = (stderr + d).slice(-4000)
    })
    const onAbort = () => child.kill('SIGKILL')
    signal?.addEventListener('abort', onAbort, { once: true })
    child.on('error', (error: NodeJS.ErrnoException) => {
      signal?.removeEventListener('abort', onAbort)
      reject(error.code === 'ENOENT' ? missing(tool) : error)
    })
    child.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort)
      if (signal?.aborted)
        return reject(signal.reason instanceof Error ? signal.reason : new Error('cancelled'))
      if (code === 0) resolve(stderr)
      else
        reject(
          new VtpError(
            `${tool} failed (exit ${code}): ${stderr.trim().split('\n').slice(-3).join(' | ')}`
          )
        )
    })
  })
}

/** A byte stream's chunks, typed: Readable's iterator yields `any`. */
async function* chunksOf(stream: Readable): AsyncGenerator<Buffer> {
  for await (const chunk of stream) {
    const piece: unknown = chunk
    if (Buffer.isBuffer(piece)) yield piece
    else if (typeof piece === 'string') yield Buffer.from(piece)
  }
}

async function collect(stream: Readable | null): Promise<Buffer> {
  const parts: Buffer[] = []
  if (!stream) return Buffer.alloc(0)
  for await (const chunk of chunksOf(stream)) parts.push(chunk)
  return Buffer.concat(parts)
}

/** `ffmpeg -version`'s first line, or a MissingDependencyError. */
export async function ffmpegVersion(tool: 'ffmpeg' | 'ffprobe' = 'ffmpeg'): Promise<string> {
  const child = launch(tool === 'ffmpeg' ? FFMPEG : FFPROBE, ['-version'], 3)
  const [out] = await Promise.all([collect(child.stdout), finished(child, tool)])
  return out.toString('utf8').split('\n')[0]?.trim() ?? tool
}

// ── probe ────────────────────────────────────────────────────────────────

const probeSchema = z.object({
  streams: z
    .array(
      z.object({
        codec_type: z.string().optional(),
        codec_name: z.string().optional(),
        width: z.number().optional(),
        height: z.number().optional(),
        duration: z.string().optional(),
        channels: z.number().optional(),
        disposition: z.object({ attached_pic: z.number().optional() }).optional(),
        tags: z.record(z.string(), z.string()).optional(),
        side_data_list: z.array(z.object({ rotation: z.number().optional() })).optional(),
      })
    )
    .default([]),
  format: z
    .object({ duration: z.string().optional(), format_name: z.string().optional() })
    .optional(),
})

export interface NodeProbe {
  durationMs: number
  hasVideo: boolean
  hasAudio: boolean
  /** Display size (rotation applied); 0 without a picture. */
  width: number
  height: number
  videoCodec?: string
  audioCodec?: string
  /** The first audio stream's channel count (1.7+); 0 without audio. */
  audioChannels: number
}

export async function probeFile(path: string, signal?: AbortSignal): Promise<NodeProbe> {
  const child = launch(
    FFPROBE,
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path],
    3
  )
  const [out] = await Promise.all([
    collect(child.stdout),
    finished(child, 'ffprobe', signal),
  ]).catch((error: unknown) => {
    if (error instanceof MissingDependencyError) throw error
    throw new VtpError(
      `ffprobe can't read ${path} (${error instanceof Error ? error.message : String(error)})`,
      'is it a media file ffmpeg reads (mp4, mov, mkv, webm, m4a, wav, mp3)? Check the path'
    )
  })
  const parsed = probeSchema.safeParse(JSON.parse(out.toString('utf8')))
  if (!parsed.success) throw new VtpError(`ffprobe's answer for ${path} wasn't readable`)
  const { streams, format } = parsed.data
  // A cover image in an mp3 or m4a is a "video" stream that isn't a picture of anything.
  const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic)
  const audio = streams.find((s) => s.codec_type === 'audio')
  const rotation = Math.abs(
    video?.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ??
      Number(video?.tags?.rotate ?? 0)
  )
  const sideways = rotation % 180 === 90
  const w = video?.width ?? 0
  const h = video?.height ?? 0
  let seconds = Number(format?.duration ?? NaN)
  if (!Number.isFinite(seconds)) {
    seconds = Math.max(0, ...streams.map((s) => Number(s.duration ?? 0)).filter(Number.isFinite))
  }
  // A MediaRecorder webm carries no duration at all: the last packet says it.
  if (!(seconds > 0)) seconds = await lastPacketSeconds(path, signal)
  return {
    durationMs: Math.round(seconds * 1000),
    hasVideo: Boolean(video && w && h),
    hasAudio: Boolean(audio),
    audioChannels: audio ? (audio.channels ?? 1) : 0,
    width: sideways ? h : w,
    height: sideways ? w : h,
    ...(video?.codec_name ? { videoCodec: video.codec_name } : {}),
    ...(audio?.codec_name ? { audioCodec: audio.codec_name } : {}),
  }
}

async function lastPacketSeconds(path: string, signal?: AbortSignal): Promise<number> {
  const child = launch(
    FFPROBE,
    ['-v', 'error', '-show_entries', 'packet=pts_time,duration_time', '-of', 'csv=p=0', path],
    3
  )
  const [out] = await Promise.all([collect(child.stdout), finished(child, 'ffprobe', signal)])
  let end = 0
  for (const line of out.toString('utf8').split('\n')) {
    const [pts, dur] = line.split(',').map(Number)
    if (pts !== undefined && Number.isFinite(pts))
      end = Math.max(end, pts + (Number.isFinite(dur) ? (dur ?? 0) : 0))
  }
  return end
}

// ── audio ────────────────────────────────────────────────────────────────

/** 16 kHz mono Float32, as the browser's decodeMono hands it over. Null: no audio, or silence. */
export async function decodeAudioFile(
  path: string,
  durationMs: number,
  signal?: AbortSignal
): Promise<Float32Array | null> {
  const child = launch(
    FFMPEG,
    [
      '-v',
      'error',
      '-nostdin',
      '-i',
      path,
      '-map',
      '0:a:0',
      '-vn',
      '-ac',
      '1',
      '-ar',
      String(AUDIO_RATE),
      '-f',
      'f32le',
      'pipe:1',
    ],
    3
  )
  // Filled as it arrives: never the whole PCM twice over.
  let out = new Float32Array(Math.ceil(((durationMs + 2000) / 1000) * AUDIO_RATE))
  let written = 0
  let carry: Buffer = Buffer.alloc(0)
  const read = (async () => {
    if (!child.stdout) return
    for await (const chunk of chunksOf(child.stdout)) {
      const buf: Buffer = carry.length ? Buffer.concat([carry, chunk]) : chunk
      const usable = buf.length - (buf.length % 4)
      const n = usable / 4
      if (written + n > out.length) {
        const grown = new Float32Array(Math.ceil((written + n) * 1.25))
        grown.set(out.subarray(0, written))
        out = grown
      }
      for (let i = 0; i < n; i++) out[written + i] = buf.readFloatLE(i * 4)
      written += n
      carry = buf.subarray(usable)
    }
  })()
  await Promise.all([read, finished(child, 'ffmpeg', signal)])
  const pcm = out.subarray(0, written)
  let peak = 0
  for (let i = 0; i < pcm.length; i++) {
    const v = Math.abs(pcm[i] ?? 0)
    if (v > peak) peak = v
  }
  return pcm.length && peak >= SILENCE_FLOOR ? pcm.slice() : null
}

/**
 * 16 kHz Float32, each channel of the first audio stream on its own (1.7+).
 * Null when no channel rises above silence.
 */
export async function decodeAudioChannels(
  path: string,
  durationMs: number,
  count: number,
  signal?: AbortSignal
): Promise<Float32Array[] | null> {
  const child = launch(
    FFMPEG,
    [
      '-v',
      'error',
      '-nostdin',
      '-i',
      path,
      '-map',
      '0:a:0',
      '-vn',
      '-ac',
      String(count),
      '-ar',
      String(AUDIO_RATE),
      '-f',
      'f32le',
      'pipe:1',
    ],
    3
  )
  let out = new Float32Array(Math.ceil(((durationMs + 2000) / 1000) * AUDIO_RATE) * count)
  let written = 0
  let carry: Buffer = Buffer.alloc(0)
  const read = (async () => {
    if (!child.stdout) return
    for await (const chunk of chunksOf(child.stdout)) {
      const buf: Buffer = carry.length ? Buffer.concat([carry, chunk]) : chunk
      const usable = buf.length - (buf.length % 4)
      const n = usable / 4
      if (written + n > out.length) {
        const grown = new Float32Array(Math.ceil((written + n) * 1.25))
        grown.set(out.subarray(0, written))
        out = grown
      }
      for (let i = 0; i < n; i++) out[written + i] = buf.readFloatLE(i * 4)
      written += n
      carry = buf.subarray(usable)
    }
  })()
  await Promise.all([read, finished(child, 'ffmpeg', signal)])
  const frames = Math.floor(written / count)
  const channels = Array.from({ length: count }, () => new Float32Array(frames))
  let peak = 0
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < count; c++) {
      const v = out[i * count + c] ?? 0
      const ch = channels[c]
      if (ch) ch[i] = v
      if (Math.abs(v) > peak) peak = Math.abs(v)
    }
  }
  return frames && peak >= SILENCE_FLOOR ? channels : null
}

/**
 * 16 kHz PCM → FLAC: lossless, about half the size of the WAV. With
 * `channels`, those are interleaved into one multichannel file and `audio` is
 * ignored.
 */
export async function encodeFlac(
  audio: Float32Array,
  signal?: AbortSignal,
  channels?: Float32Array[]
): Promise<Buffer> {
  const count = channels?.length ?? 1
  let pcm = audio
  if (channels && channels.length > 1) {
    const frames = Math.max(...channels.map((c) => c.length))
    pcm = new Float32Array(frames * count)
    for (let i = 0; i < frames; i++)
      for (let c = 0; c < count; c++) pcm[i * count + c] = channels[c]?.[i] ?? 0
  } else if (channels?.[0]) {
    pcm = channels[0]
  }
  const child = launch(
    FFMPEG,
    [
      '-v',
      'error',
      '-f',
      'f32le',
      '-ar',
      String(AUDIO_RATE),
      '-ac',
      String(count),
      '-i',
      'pipe:0',
      '-c:a',
      'flac',
      '-f',
      'flac',
      'pipe:1',
    ],
    3
  )
  const done = finished(child, 'ffmpeg', signal)
  const out = collect(child.stdout)
  const stdin = child.stdin
  if (stdin) {
    stdin.on('error', () => undefined)
    stdin.end(Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength))
  }
  const [flac] = await Promise.all([out, done])
  return flac
}

// ── the picture ──────────────────────────────────────────────────────────

/** The two grids of every candidate, in order, plus how they were taken. */
export interface SignatureStream {
  stepMs: number
  /** Candidate times, as the browser's candidateTimes gives them. */
  times: number[]
  sigs: Signature[]
  vsigs: Signature[]
  /** The picture's size as read (crop applied). */
  width: number
  height: number
}

export interface PassOptions {
  crop?: FrameBox
  signal?: AbortSignal
  /** Candidates read so far, of `total`. */
  onProgress?: (done: number, total: number) => void
}

/** The crop in whole pixels, rounded as the browser's `cropped` source rounds it. */
function cropPixels(crop: FrameBox, w: number, h: number) {
  return {
    x: Math.round(crop.x * w),
    y: Math.round(crop.y * h),
    w: Math.max(1, Math.round(crop.w * w)),
    h: Math.max(1, Math.round(crop.h * h)),
  }
}

/** fps (the frame on screen at each step) and the crop: identical in both passes. */
function candidateChain(stepMs: number, probe: NodeProbe, crop?: FrameBox): string {
  const chain = [`fps=fps=1000/${stepMs}:round=up`]
  if (crop) {
    const c = cropPixels(crop, probe.width, probe.height)
    chain.push(`crop=${c.w}:${c.h}:${c.x}:${c.y}`)
  }
  return chain.join(',')
}

function readSize(probe: NodeProbe, crop?: FrameBox): { width: number; height: number } {
  if (!crop) return { width: probe.width, height: probe.height }
  const c = cropPixels(crop, probe.width, probe.height)
  return { width: c.w, height: c.h }
}

/** Fixed-size frames out of a raw stream, with backpressure. */
async function* rawFrames(stream: Readable, size: number): AsyncGenerator<Buffer> {
  let pending: Buffer[] = []
  let have = 0
  for await (const chunk of chunksOf(stream)) {
    let buf = chunk
    if (have) {
      pending.push(buf)
      have += buf.length
      if (have < size) continue
      buf = Buffer.concat(pending, have)
      pending = []
      have = 0
    }
    let at = 0
    while (buf.length - at >= size) {
      yield buf.subarray(at, at + size)
      at += size
    }
    if (at < buf.length) {
      pending = [buf.subarray(at)]
      have = buf.length - at
    }
  }
}

/** Pass one: both signature grids of every candidate. */
export async function readSignatures(
  path: string,
  probe: NodeProbe,
  opts: PassOptions = {}
): Promise<SignatureStream> {
  const { times, stepMs } = candidateTimes(probe.durationMs, 'webcodecs')
  const size = readSize(probe, opts.crop)
  const rows = sigRows(size.width, size.height)
  const vrows = vsigRows(rows)
  const graph =
    `[0:v:0]${candidateChain(stepMs, probe, opts.crop)},split=2[a][b];` +
    `[a]scale=${SIG_COLS}:${rows}:flags=area,format=rgba[s];` +
    `[b]scale=${VSIG_COLS}:${vrows}:flags=area,format=rgba[v]`
  const child = launch(
    FFMPEG,
    [
      '-v',
      'error',
      '-nostdin',
      '-i',
      path,
      '-an',
      '-sn',
      '-dn',
      '-filter_complex',
      graph,
      '-map',
      '[s]',
      '-f',
      'rawvideo',
      'pipe:1',
      '-map',
      '[v]',
      '-f',
      'rawvideo',
      'pipe:3',
    ],
    4
  )
  const sigs: Signature[] = []
  const vsigs: Signature[] = []
  const total = times.length
  const main = (async () => {
    if (!child.stdout) return
    for await (const frame of rawFrames(child.stdout, SIG_COLS * rows * 4)) {
      sigs.push(
        signatureFromRgba(
          new Uint8ClampedArray(frame.buffer, frame.byteOffset, frame.byteLength),
          SIG_COLS,
          rows
        )
      )
      if (sigs.length % 40 === 0) opts.onProgress?.(Math.min(sigs.length, total), total)
    }
  })()
  const scroll = (async () => {
    const fd3 = child.stdio[3]
    if (!fd3 || !('read' in fd3)) return
    for await (const frame of rawFrames(fd3, VSIG_COLS * vrows * 4)) {
      vsigs.push(
        signatureFromRgba(
          new Uint8ClampedArray(frame.buffer, frame.byteOffset, frame.byteLength),
          VSIG_COLS,
          vrows
        )
      )
    }
  })()
  await Promise.all([main, scroll, finished(child, 'ffmpeg', opts.signal)])
  throwIfAborted(opts.signal)
  opts.onProgress?.(total, total)
  return { stepMs, times, sigs, vsigs, width: size.width, height: size.height }
}

/**
 * Pass two: candidates `ns` (ascending, unique) at the size they are held,
 * each handed to `onFrame` before the next is read.
 */
export async function readCandidates(
  path: string,
  probe: NodeProbe,
  stepMs: number,
  ns: number[],
  onFrame: (n: number, frame: RgbaFrame) => Promise<void>,
  opts: PassOptions = {}
): Promise<void> {
  const wanted = [...new Set(ns)].sort((a, b) => a - b)
  // One pass per batch of selects; a long take's keepers can outgrow an argument.
  const batches: number[][] = [[]]
  let chars = 0
  for (const n of wanted) {
    const term = `eq(n,${n})+`.length
    if (chars + term > MAX_SELECT_CHARS) {
      batches.push([])
      chars = 0
    }
    batches[batches.length - 1]?.push(n)
    chars += term
  }
  const size = readSize(probe, opts.crop)
  const hold = holdSize(size.width, size.height)
  const scale = hold.width === size.width ? '' : `,scale=${hold.width}:${hold.height}:flags=lanczos`
  let done = 0
  for (const batch of batches) {
    if (!batch.length) continue
    const select = `select='${batch.map((n) => `eq(n\\,${n})`).join('+')}'`
    const graph = `[0:v:0]${candidateChain(stepMs, probe, opts.crop)},${select}${scale},format=rgba[o]`
    const child = launch(
      FFMPEG,
      [
        '-v',
        'error',
        '-nostdin',
        '-i',
        path,
        '-an',
        '-sn',
        '-dn',
        '-filter_complex',
        graph,
        '-map',
        '[o]',
        '-fps_mode',
        'passthrough',
        '-f',
        'rawvideo',
        'pipe:1',
      ],
      3
    )
    const exit = finished(child, 'ffmpeg', opts.signal)
    let i = 0
    if (child.stdout) {
      for await (const frame of rawFrames(child.stdout, hold.width * hold.height * 4)) {
        const n = batch[i++]
        if (n === undefined) break
        await onFrame(n, { width: hold.width, height: hold.height, data: frame })
        opts.onProgress?.(++done, wanted.length)
      }
    }
    await exit
  }
}

// ── pieces ───────────────────────────────────────────────────────────────

/**
 * Files recorded as consecutive pieces of one recording, joined into one
 * without re-encoding (ffmpeg's concat demuxer, stream copy). `list` is where
 * the playlist goes; it's removed after.
 */
export async function concatMedia(
  paths: string[],
  dest: string,
  list: string,
  signal?: AbortSignal
): Promise<void> {
  const quote = (p: string) => `'${p.replace(/'/g, "'\\''")}'`
  writeFileSync(list, `ffconcat version 1.0\n${paths.map((p) => `file ${quote(p)}`).join('\n')}\n`)
  try {
    const child = launch(
      FFMPEG,
      [
        '-v',
        'error',
        '-nostdin',
        '-y',
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        list,
        '-map',
        '0',
        '-c',
        'copy',
        dest,
      ],
      3
    )
    await finished(child, 'ffmpeg', signal)
  } finally {
    rmSync(list, { force: true })
  }
}
