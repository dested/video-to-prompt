import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, extname, join, resolve } from 'node:path'
import { contentTypeFor } from '../container.js'
import { tileLabel } from '../distill.js'
import { mmss, mmssFile, pad2, recDirName } from '../format.js'
import type { GridFrame } from '../grids.js'
import {
  buildManifestTxt,
  buildRecordingJson,
  buildReport,
  buildTranscriptTxt,
  sheetFile,
} from '../report.js'
import { isMajor } from '../select.js'
import { diffSignatures } from '../signature.js'
import { slugify } from '../slug.js'
import { speakerStats } from '../speakers.js'
import type { Recording, RecordingFrame, Session, TranscriptSegment } from '../types.js'
import { blobOf } from './bytes.js'
import { jpegSignature, makeGridsNode } from './canvas.js'
import {
  prepareOut,
  vtpReportOptions,
  type DistillFilesOptions,
  type DistillFilesResult,
  type TakeSummary,
} from './distill.js'
import { UsageError } from './errors.js'
import { concatMedia } from './ffmpeg.js'
import { processPiece, type Piece, type PieceVoice } from './pieces.js'

/**
 * Pieces of one recording, laid end to end as one take: one clock, one
 * transcript, one set of keyframes, one cast of voices. Each piece's own work
 * comes from the piece cache (`warmPiece`), so a warmed hour joins in seconds.
 *
 * Keyframes are chosen per piece (the Selector starts afresh at each piece's
 * first frame); a piece's opening frame that shows what the previous piece
 * ended on is dropped. Named voices (a `--channels` name) are the same person
 * in every piece; the diarizer's voices, numbered per piece, are matched
 * across pieces by voiceprint.
 */

/** Cosine similarity a voice must reach to be the same person as one heard in an earlier piece. */
export const LINK_SIMILARITY = 0.5
/** …and a voice with little speech (a noisier print). */
export const LINK_SIMILARITY_SHORT = 0.35
/** Talk below this makes a voice "short". */
const SHORT_TALK_MS = 4000
/** A line ending this close to a piece's end, and its voice's next line starting this close after, are one line. */
const JOIN_GAP_MS = 1500
/** Joined lines stay under this. */
const JOIN_MAX_MS = 30000

/** One voice of one piece, as the linker sees it. */
export interface VoiceRef {
  piece: number
  id: number
  talkMs: number
  name?: string
  channel?: number
  print?: number[]
}

export interface LinkedVoices {
  /** `${piece}:${id}` → the id the joined take's lines carry. */
  ids: Map<string, number>
  /** Names of the joined take's voices. */
  names: Map<number, string>
  /** Unnamed voices that had no voiceprint, so stand alone. */
  unprinted: number
}

function cosine(a: number[], b: Float64Array): number {
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i++) {
    const x = a[i] ?? 0
    const y = b[i] ?? 0
    dot += x * y
    na += x * x
    nb += y * y
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0
}

/**
 * One cast for the whole recording. Named voices join by name and come
 * first (by channel). Unnamed ones are taken piece by piece: each pairs with
 * the earlier voice its print is most like, best pairs first, one pair per
 * voice in a piece (the diarizer said they differ), above LINK_SIMILARITY;
 * the rest are new voices. Then ranked by talk time. Pure.
 */
export function linkVoices(voices: VoiceRef[]): LinkedVoices {
  const named = new Map<string, { channel: number; first: number; talk: number }>()
  interface Cluster {
    sum: Float64Array | null
    talk: number
    first: number
    members: string[]
  }
  const clusters: Cluster[] = []
  let unprinted = 0
  const pieces = [...new Set(voices.map((v) => v.piece))].sort((a, b) => a - b)
  for (const p of pieces) {
    const mine = voices.filter((v) => v.piece === p)
    for (const v of mine) {
      if (!v.name) continue
      const n = named.get(v.name)
      if (n) n.talk += v.talkMs
      else named.set(v.name, { channel: v.channel ?? 0, first: p, talk: v.talkMs })
    }
    const open = mine.filter((v) => !v.name)
    const pairs: { v: VoiceRef; c: Cluster; sim: number }[] = []
    for (const v of open) {
      if (!v.print?.length) continue
      for (const c of clusters) {
        if (!c.sum) continue
        const sim = cosine(v.print, c.sum)
        const bar = v.talkMs < SHORT_TALK_MS ? LINK_SIMILARITY_SHORT : LINK_SIMILARITY
        if (sim >= bar) pairs.push({ v, c, sim })
      }
    }
    pairs.sort((a, b) => b.sim - a.sim)
    const placed = new Map<VoiceRef, Cluster>()
    const taken = new Set<Cluster>()
    for (const { v, c } of pairs) {
      if (placed.has(v) || taken.has(c)) continue
      placed.set(v, c)
      taken.add(c)
    }
    for (const v of open) {
      let c = placed.get(v)
      if (!c) {
        c = { sum: null, talk: 0, first: p, members: [] }
        clusters.push(c)
        if (!v.print?.length) unprinted++
      }
      c.members.push(`${v.piece}:${v.id}`)
      c.talk += v.talkMs
      if (v.print?.length) {
        const sum = (c.sum ??= new Float64Array(v.print.length))
        const w = Math.max(1, v.talkMs)
        for (let i = 0; i < sum.length; i++) sum[i] = (sum[i] ?? 0) + (v.print[i] ?? 0) * w
      }
    }
  }

  const ids = new Map<string, number>()
  const names = new Map<number, string>()
  const order = [...named.entries()].sort(
    (a, b) => a[1].channel - b[1].channel || a[1].first - b[1].first
  )
  for (const [name] of order) {
    const id = names.size + 1
    names.set(id, name)
    for (const v of voices) if (v.name === name) ids.set(`${v.piece}:${v.id}`, id)
  }
  let next = names.size + 1
  for (const c of [...clusters].sort((a, b) => b.talk - a.talk || a.first - b.first)) {
    for (const m of c.members) ids.set(m, next)
    next++
  }
  return { ids, names, unprinted }
}

/** What the joining needs of each piece. */
export interface MergeInput {
  durationMs: number
  take: Recording
  voices: PieceVoice[]
}

export interface Merged {
  transcript: TranscriptSegment[]
  frames: RecordingFrame[]
  /** For each joined frame (by index), the piece and file it's copied from. */
  sources: Map<number, { piece: number; file: string }>
  /** Each piece's start on the joined clock. */
  offsets: number[]
  durationMs: number
  linked: LinkedVoices
}

/**
 * The pieces' takes as one: times moved onto one clock, frames renumbered
 * (`dropFirst[k]`: piece k's first frame repeats what piece k-1 ended on),
 * voices linked, and a line cut by a piece boundary joined again. Pure.
 */
export function mergePieces(pieces: MergeInput[], dropFirst: boolean[] = []): Merged {
  const offsets: number[] = []
  let at = 0
  for (const p of pieces) {
    offsets.push(at)
    at += p.durationMs
  }
  const linked = linkVoices(
    pieces.flatMap((p, piece) =>
      p.voices.map((v) => ({
        piece,
        id: v.id,
        talkMs: v.talkMs,
        ...(v.name ? { name: v.name } : {}),
        ...(v.channel !== undefined ? { channel: v.channel } : {}),
        ...(v.print ? { print: v.print } : {}),
      }))
    )
  )

  // Lines, on one clock; a line a boundary cut in two is one line again.
  const transcript: TranscriptSegment[] = []
  for (const [k, p] of pieces.entries()) {
    const offset = offsets[k] ?? 0
    for (const line of p.take.meta.transcript) {
      const speaker =
        line.speaker === undefined ? undefined : linked.ids.get(`${k}:${line.speaker}`)
      const { speaker: _old, tl: _tl, ...rest } = line
      const moved: TranscriptSegment = { ...rest, t: line.t + offset }
      if (speaker !== undefined) moved.speaker = speaker
      const prev = k > 0 && line.t < JOIN_GAP_MS ? lastOf(transcript, speaker, offset) : undefined
      if (prev && prev.d !== undefined && line.d !== undefined) {
        const end = prev.t + prev.d
        const gap = moved.t - end
        if (
          gap >= 0 &&
          gap < JOIN_GAP_MS &&
          end > offset - JOIN_GAP_MS &&
          moved.t + line.d - prev.t <= JOIN_MAX_MS
        ) {
          prev.text = `${prev.text} ${moved.text}`
          prev.d = moved.t + line.d - prev.t
          continue
        }
      }
      transcript.push(moved)
    }
  }
  transcript.sort((a, b) => a.t - b.t)

  // Frames, renumbered; a repeated opening frame stands in for the one before it.
  const frames: RecordingFrame[] = []
  const sources = new Map<number, { piece: number; file: string }>()
  let lastWhole: number | undefined
  for (const [k, p] of pieces.entries()) {
    const offset = offsets[k] ?? 0
    const indexOf = new Map<number, number>()
    for (const [i, f] of p.take.meta.frames.entries()) {
      if (i === 0 && k > 0 && dropFirst[k] && !f.detail && lastWhole !== undefined) {
        indexOf.set(f.index, lastWhole)
        continue
      }
      const index = frames.length + 1
      indexOf.set(f.index, index)
      const t = f.t + offset
      const base = f.detail ? indexOf.get(f.detail.of) : undefined
      const { detail: _d, tl: _tl, seen, ...rest } = f
      const frame: RecordingFrame = {
        ...rest,
        index,
        t,
        file: `frames/${pad2(index)}-${mmssFile(t)}.jpg`,
        ...(seen?.length
          ? { seen: seen.map(([a, b]): [number, number] => [a + offset, b + offset]) }
          : {}),
        ...(f.detail && base !== undefined ? { detail: { of: base, box: f.detail.box } } : {}),
      }
      frames.push(frame)
      sources.set(index, { piece: k, file: f.file })
      if (!frame.detail) lastWhole = index
    }
  }
  return { transcript, frames, sources, offsets, durationMs: at, linked }
}

function lastOf(
  lines: TranscriptSegment[],
  speaker: number | undefined,
  before: number
): TranscriptSegment | undefined {
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]
    if (!l || l.t >= before) continue
    if (l.speaker === speaker) return l
    if (l.t + (l.d ?? 0) < before - JOIN_GAP_MS) return undefined
  }
  return undefined
}

/** Whether piece k's opening frame shows what piece k-1's last whole frame shows (no major change). */
async function repeats(prev: Piece, next: Piece): Promise<boolean> {
  const last = [...prev.take.meta.frames].reverse().find((f) => !f.detail)
  const first = next.take.meta.frames[0]
  if (!last || !first || first.detail) return false
  const [a, b] = await Promise.all([
    jpegSignature(readFileSync(join(prev.dir, last.file))),
    jpegSignature(readFileSync(join(next.dir, first.file))),
  ])
  return !isMajor(diffSignatures(a, b))
}

/** A piece's file name without the piece number: "standup.p001.mkv" → "standup". */
export function pieceStem(path: string): string {
  return basename(path, extname(path)).replace(/[._-]p\d{2,}$/i, '')
}

export interface PieceSummary {
  source: string
  durationMs: number
  /** Its work was already done (warmed, or a run before). */
  warm: boolean
  /** Deepgram audio this run paid for it, ms. */
  billedMs: number
}

/** Pieces of one recording in, one folder out: the same result as `distillFiles`, with one take. */
export async function distillContinuous(
  paths: string[],
  opts: DistillFilesOptions
): Promise<DistillFilesResult & { pieces: PieceSummary[] }> {
  const started = Date.now()
  if (!paths.length) throw new UsageError('no recording given', 'vtp <piece...> --continuous')
  const out = resolve(opts.out)
  const videoMode = opts.video ?? 'link'
  const title = opts.title?.trim() || pieceStem(paths[0] ?? 'recording')

  const pieces: Piece[] = []
  for (const [i, path] of paths.entries()) {
    const piece = await processPiece(path, opts)
    opts.onProgress?.({
      kind: 'piece',
      path: resolve(path),
      part: i + 1,
      of: paths.length,
      warm: piece.cached,
    })
    pieces.push(piece)
  }

  const dropFirst = [false]
  for (let k = 1; k < pieces.length; k++) {
    const prev = pieces[k - 1]
    const next = pieces[k]
    dropFirst.push(Boolean(prev && next && (await repeats(prev, next))))
  }
  const merged = mergePieces(
    pieces.map((p) => ({ durationMs: p.record.durationMs, take: p.take, voices: p.record.voices })),
    dropFirst
  )

  const first = pieces[0]
  if (!first) throw new UsageError('no recording given', 'vtp <piece...> --continuous')
  const now = Date.now()
  const session: Session = {
    id: crypto.randomUUID(),
    name: title,
    slug: slugify(title),
    createdAt: now,
    updatedAt: now,
    origin: '',
    recCount: 1,
  }
  const said = pieces.find((p) => p.take.meta.transcript.length)?.take.meta
  const sampling = pieces.find((p) => p.take.meta.sampling)?.take.meta.sampling
  const known = [...merged.linked.names].map(([id, name]) => ({ id, name }))
  const speakers = speakerStats(merged.transcript, known)
  const unnamed = pieces.some((p) => p.record.voices.some((v) => !v.name))
  const label = said?.transcriberLabel
    ? `${said.transcriberLabel}; one recording in ${pieces.length} pieces${
        unnamed && pieces.length > 1
          ? merged.linked.unprinted
            ? ', voices numbered per piece where no voiceprint could be made'
            : ', voices matched across pieces by voiceprint (WeSpeaker)'
          : ''
      }`
    : undefined
  const startedAt = first.take.meta.startedAt
  const take: Recording = {
    id: crypto.randomUUID(),
    sessionId: session.id,
    index: 1,
    createdAt: startedAt,
    state: 'done',
    mime: first.take.mime,
    chunks: 0,
    meta: {
      startedAt,
      durationMs: merged.durationMs,
      sampled: pieces.reduce((n, p) => n + p.take.meta.sampled, 0),
      ...(sampling ? { sampling } : {}),
      ...(sampling && opts.crop ? { crop: opts.crop } : {}),
      frames: merged.frames,
      transcript: merged.transcript,
      ...(merged.transcript.length && said?.transcriber ? { transcriber: said.transcriber } : {}),
      ...(merged.transcript.length && label ? { transcriberLabel: label } : {}),
      ...(merged.transcript.length && said?.transcriberRequestId
        ? { transcriberRequestId: said.transcriberRequestId }
        : {}),
      ...(speakers.length ? { speakers } : {}),
      events: [],
      videoFile: first.take.meta.videoFile,
    },
  }

  // The folder: frames copied out of the piece cache, sheets drawn over the joined set.
  prepareOut(out)
  const dir = join(out, recDirName(1))
  mkdirSync(join(dir, 'frames'), { recursive: true })
  const grid: GridFrame[] = []
  const blobs = new Map<number, Blob>()
  for (const frame of merged.frames) {
    const src = merged.sources.get(frame.index)
    const piece = src ? pieces[src.piece] : undefined
    if (!src || !piece) continue
    const bytes = readFileSync(join(piece.dir, src.file))
    writeFileSync(join(dir, frame.file), bytes)
    blobs.set(frame.index, blobOf(bytes, contentTypeFor(frame.file)))
  }
  for (const frame of merged.frames) {
    const blob = blobs.get(frame.index)
    if (!blob) continue
    const base = frame.detail ? blobs.get(frame.detail.of) : undefined
    grid.push({
      blob,
      label: tileLabel(frame, 0),
      ...(frame.change ? { change: frame.change } : {}),
      ...(frame.detail && base ? { detail: { base, box: frame.detail.box } } : {}),
    })
  }
  if (grid.length) {
    opts.onProgress?.({ kind: 'stage', stage: { stage: 'sheets', pct: -1 } })
    const sheets = await makeGridsNode(grid, opts.sheetWidth ? { width: opts.sheetWidth } : {})
    for (const [n, sheet] of sheets.entries()) {
      const path = join(out, ...sheetFile(n + 1, `${recDirName(1)}/`).split('/'))
      mkdirSync(join(dir, 'grids'), { recursive: true })
      writeFileSync(path, new Uint8Array(await sheet.arrayBuffer()))
    }
  }

  const sources = paths.map((p) => resolve(p))
  const lastSource = sources[sources.length - 1] ?? ''
  const where =
    sources.length > 1
      ? `${sources[0]} … ${basename(lastSource)} (${sources.length} pieces of one recording)`
      : (sources[0] ?? '')
  if (videoMode === 'copy') {
    opts.onProgress?.({
      kind: 'stage',
      stage: { stage: 'build', pct: -1, detail: 'joining the video' },
    })
    await concatMedia(
      sources,
      join(dir, take.meta.videoFile),
      join(dir, '.pieces.ffconcat'),
      opts.signal
    )
  }
  const reportOpts = vtpReportOptions([take], videoMode === 'copy' ? 'copy' : 'none', [where])
  opts.onProgress?.({ kind: 'stage', stage: { stage: 'build', pct: -1 } })
  writeFileSync(join(dir, 'transcript.txt'), buildTranscriptTxt(take.meta))
  writeFileSync(join(dir, 'recording.json'), buildRecordingJson(session, take))
  writeFileSync(join(out, 'report.md'), buildReport(session, [take], reportOpts))
  writeFileSync(join(out, 'MANIFEST.txt'), buildManifestTxt(session, [take], reportOpts))

  const summaries: PieceSummary[] = pieces.map((p, i) => ({
    source: sources[i] ?? p.record.source,
    durationMs: p.record.durationMs,
    warm: p.cached,
    billedMs: p.cached ? 0 : p.record.billedMs,
  }))
  const billedMs = summaries.reduce((n, p) => n + p.billedMs, 0)
  const summary: TakeSummary = {
    part: 1,
    source: sources[0] ?? '',
    dir,
    durationMs: merged.durationMs,
    frames: merged.frames.length,
    lines: merged.transcript.length,
    speakers,
    ...(take.meta.transcriberLabel ? { transcriber: take.meta.transcriberLabel } : {}),
    ...(take.meta.transcriberRequestId ? { requestId: take.meta.transcriberRequestId } : {}),
    billedMs,
    fromCache: pieces.every((p) => p.cached || p.record.fromTranscriptCache),
  }
  return {
    ok: true,
    out,
    report: join(out, 'report.md'),
    manifest: join(out, 'MANIFEST.txt'),
    title,
    durationMs: merged.durationMs,
    duration: mmss(merged.durationMs),
    frames: merged.frames.length,
    lines: merged.transcript.length,
    speakers: speakers.length,
    ...(summary.transcriber ? { transcriber: summary.transcriber } : {}),
    requestIds: pieces.flatMap((p) => (p.record.requestId ? [p.record.requestId] : [])),
    billedMinutes: Math.round((billedMs / 60000) * 100) / 100,
    fromCache: billedMs === 0 && Boolean(said),
    offline: Boolean(opts.offline),
    takes: [summary],
    pieces: summaries,
    wallMs: Date.now() - started,
  }
}
