import { createHash } from 'node:crypto'
import { createReadStream, statSync } from 'node:fs'
import { basename, extname } from 'node:path'
import type { MediaPlatform } from '../distill.js'
import type { FrameBox } from '../types.js'
import { makeGridsNode } from './canvas.js'
import { UsageError } from './errors.js'
import {
  decodeAudioChannels,
  decodeAudioFile,
  probeFile,
  readSignatures,
  type NodeProbe,
  type SignatureStream,
} from './ffmpeg.js'
import { extractFromSignatures } from './frames.js'

/**
 * `distill`'s media stages on ffmpeg and Skia, for a file on disk. The words
 * and the picture overlap here (the browser can't afford to): the signature
 * pass starts the moment a clip is probed and runs while the audio is decoded
 * and transcribed, and the Selector replays it once the lines are known.
 */

/** One recording on disk. */
export interface NodeClip {
  path: string
  /** Only this part of the picture (fractions of the frame). */
  crop?: FrameBox
}

/** What the platform is busy with, for a progress line. */
export type NodeActivity =
  | { kind: 'probed'; path: string; probe: NodeProbe }
  | { kind: 'signatures'; path: string; done: number; total: number }
  | { kind: 'keyframes'; path: string; done: number; total: number }
  | { kind: 'hashed'; path: string }

export interface NodePlatformOptions {
  /** Read the picture at all. Default true; false for words only. */
  frames?: boolean
  /** Start hashing the file (the transcript cache's key) as soon as it's probed. Default false. */
  prefetchHash?: boolean
  onActivity?: (a: NodeActivity) => void
  signal?: AbortSignal
}

const MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.mka': 'audio/x-matroska',
  '.webm': 'video/webm',
  '.avi': 'video/x-msvideo',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
}

export function mimeFor(path: string): string {
  return MIME[extname(path).toLowerCase()] ?? ''
}

interface ClipState {
  probe?: Promise<NodeProbe>
  signatures?: Promise<SignatureStream>
  hash?: Promise<string>
}

export function nodePlatform(opts: NodePlatformOptions = {}): MediaPlatform<NodeClip> {
  const state = new Map<NodeClip, ClipState>()
  const of = (clip: NodeClip): ClipState => {
    let s = state.get(clip)
    if (!s) state.set(clip, (s = {}))
    return s
  }
  const wantFrames = opts.frames ?? true

  return {
    describe: (clip) => {
      // A recorder's own name for the file says when it began ("2026-11-20 12.06 Devlog.mp4");
      // otherwise the mtime says when it ended.
      const named = timeInName(basename(clip.path))
      return {
        name: basename(clip.path),
        type: mimeFor(clip.path),
        lastModified: named ?? statSync(clip.path).mtimeMs,
        ...(named === undefined ? { stampedAtEnd: true } : {}),
        ...(clip.crop ? { crop: clip.crop } : {}),
      }
    },
    probe: async (clip, signal) => {
      const s = of(clip)
      s.probe ??= probeFile(clip.path, signal ?? opts.signal)
      const probe = await s.probe
      opts.onActivity?.({ kind: 'probed', path: clip.path, probe })
      if (opts.prefetchHash && !s.hash) {
        s.hash = hashFile(clip.path, signal ?? opts.signal)
        s.hash.catch(() => undefined)
      }
      if (wantFrames && probe.hasVideo && !s.signatures) {
        s.signatures = readSignatures(clip.path, probe, {
          crop: clip.crop,
          signal: signal ?? opts.signal,
          onProgress: (done, total) =>
            opts.onActivity?.({ kind: 'signatures', path: clip.path, done, total }),
        })
        // Awaited in extractFrames; until then a failure must not surface as unhandled.
        s.signatures.catch(() => undefined)
      }
      return { durationMs: probe.durationMs, hasVideo: probe.hasVideo }
    },
    decodeAudio: async (clip, signal) => {
      const probe = await (of(clip).probe ?? probeFile(clip.path, signal))
      if (!probe.hasAudio) return null
      return decodeAudioFile(clip.path, probe.durationMs, signal ?? opts.signal)
    },
    decodeChannels: async (clip, count, signal) => {
      const probe = await (of(clip).probe ?? probeFile(clip.path, signal))
      if (!probe.hasAudio) return null
      if (probe.audioChannels !== count) {
        throw new UsageError(
          `${basename(clip.path)} has ${probe.audioChannels} audio channel${probe.audioChannels === 1 ? '' : 's'}, and --channels names ${count}`,
          `give one entry per channel (a stereo file: --channels "Sal,*", left first), or drop --channels`
        )
      }
      return decodeAudioChannels(clip.path, probe.durationMs, count, signal ?? opts.signal)
    },
    extractFrames: async (clip, durationMs, extract) => {
      const s = of(clip)
      const probe = await (s.probe ?? probeFile(clip.path, extract.signal))
      const stream = await (s.signatures ??
        readSignatures(clip.path, probe, { crop: clip.crop, signal: extract.signal }))
      // The signatures are only needed until the picks are cut.
      s.signatures = undefined
      return extractFromSignatures(
        clip.path,
        { ...probe, durationMs },
        stream,
        extract.narration ?? [],
        {
          crop: clip.crop,
          signal: extract.signal,
          onProgress: (done, total) => {
            extract.onProgress?.(done / Math.max(1, total))
            opts.onActivity?.({ kind: 'keyframes', path: clip.path, done, total })
          },
        }
      )
    },
    makeGrids: (frames, grid) => makeGridsNode(frames, grid),
    hash: (clip, signal) => {
      const s = of(clip)
      s.hash ??= hashFile(clip.path, signal ?? opts.signal).then((hash) => {
        opts.onActivity?.({ kind: 'hashed', path: clip.path })
        return hash
      })
      return s.hash
    },
    audioFirst: false,
  }
}

/**
 * When a file's name says it was recorded, local time: "2026-11-20 12.06",
 * OBS's "2026-11-20 12-06-33", macOS's "Screen Recording 2026-11-20 at
 * 12.06.33". Undefined when the name says nothing plausible.
 */
export function timeInName(name: string): number | undefined {
  const m =
    /(\d{4})-(\d{2})-(\d{2})(?:[ _T-]+|\s+at\s+)(\d{1,2})[.:h-](\d{2})(?:[.:m-](\d{2}))?/.exec(name)
  if (!m) return undefined
  const [y, mo, d, h, mi, se] = m.slice(1).map((v) => (v === undefined ? 0 : Number(v)))
  if (y === undefined || mo === undefined || d === undefined || h === undefined || mi === undefined)
    return undefined
  if (y < 2000 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59)
    return undefined
  const at = new Date(y, mo - 1, d, h, mi, se ?? 0).getTime()
  return Number.isFinite(at) ? at : undefined
}

/** sha256 of the file's bytes: the transcript cache's key, whatever the file is called. */
export function hashFile(path: string, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(path, { highWaterMark: 4 << 20, signal })
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}
