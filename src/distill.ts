import { decodeMono, SAMPLE_RATE } from './audio.js'
import { mixDown } from './channels.js'
import { dropUnheard } from './unheard.js'
import { CancelledError, isCancelled } from './cancel.js'
import { containerFor, contentTypeFor } from './container.js'
import type { FrameEngine } from './decode.js'
import { mmss, pad2, recDirName } from './format.js'
import { extractFrames, type ExtractedFrames, type ExtractOptions } from './frames.js'
import { makeGrids, type GridFrame, type GridOptions } from './grids.js'
import { probeClip } from './probe.js'
import { speakerStats } from './speakers.js'
import {
  buildManifestTxt,
  buildRecordingJson,
  buildReport,
  buildTranscriptTxt,
  sheetFile,
  type ReportOptions,
} from './report.js'
import { slugify } from './slug.js'
import type {
  ClipInput,
  DistillStage,
  FrameBox,
  OutputFile,
  Recording,
  RecordingFrame,
  Session,
  Speaker,
  StageProgress,
  TranscriberId,
  TranscriptSegment,
} from './types.js'

/**
 * The pipeline, end to end: already-recorded clips in, a complete walkthrough
 * file set out — deduped keyframes, 3×3 contact sheets, a transcript (when a
 * transcriber is plugged in), report.md and MANIFEST.txt. What happens to the
 * files afterwards — upload, zip, hand to an agent directly — is the caller's
 * business; every path is walkthrough-relative so the set moves as one folder.
 *
 * One clip at a time, on purpose: a phone has a few hundred MB of headroom and
 * a decoded minute of audio is ~2 MB of Float32 before the frames are counted.
 */

/** Mirrors timeline.ts: a take with no measured duration still occupies a second of the clock. */
const MIN_SPAN_MS = 1000

/** "03 · 0:05", plus how long it lasted when the state didn't stick. Times are the report's (walkthrough) clock. */
export function tileLabel(frame: RecordingFrame, axisStart: number): string {
  const held =
    frame.transient && frame.held !== undefined
      ? ` · gone after ${(frame.held / 1000).toFixed(1)} s`
      : ''
  const detail = frame.detail ? ` · on ${pad2(frame.detail.of)}` : ''
  return `${pad2(frame.index)} · ${mmss(axisStart + frame.t)}${detail}${held}`
}

/**
 * What a transcriber hands back: the lines, or the lines plus the engine that
 * actually wrote them, for a transcriber that routes between several (a hosted
 * endpoint that prefers one provider and falls back to another).
 */
export type Heard =
  | TranscriptSegment[]
  | {
      segments: TranscriptSegment[]
      label?: string
      /** Voices by rank, when the engine told them apart (1.4+). Recomputed from the lines when absent. */
      speakers?: Speaker[]
      /** The provider's id for the request (1.4+), kept in recording.json. */
      requestId?: string
    }

/** Speech-to-text over the decoded narration. Return null to ship without words — never throw for "no transcript". */
export type TranscribeFn = (
  audio: Float32Array,
  ctx: {
    /** Always `SAMPLE_RATE` (16 kHz mono). */
    sampleRate: number
    /** 0..1 through this clip's transcription. */
    onProgress: (fraction: number) => void
    signal?: AbortSignal
    /** Which clip this is (1.4+). `hash` is a content hash when the platform computed one: a cache key. */
    clip?: { name: string; index: number; hash?: string }
    /** Each channel on its own, at `sampleRate` (1.7+), when the transcriber asked (`channels`). `audio` is their mix. */
    channels?: Float32Array[]
  }
) => Promise<Heard | null>

export interface Transcriber {
  /** Short stable id, stored in recording.json ('whisper', 'groq', anything). */
  id: TranscriberId
  /** How the report names it where it says who wrote the words (e.g. "Whisper large-v3-turbo, hosted"). Default: the id. A label `run` returns wins. */
  label?: string
  /**
   * How many channels it wants apart (1.7+): the platform decodes the clip's
   * channels separately and `run` gets them in `ctx.channels`. Absent: the
   * mono mix only.
   */
  channels?: number
  run: TranscribeFn
}

/**
 * The cleanup pass after transcription: fix what a speech engine can't know —
 * product nouns, library names, acronyms. Must return the SAME number of
 * segments with only `text` changed, or null to keep the originals. Timings
 * never cross this boundary.
 */
export type Polisher = (
  segments: TranscriptSegment[],
  ctx: { signal?: AbortSignal }
) => Promise<TranscriptSegment[] | null>

export interface DistillOptions {
  title: string
  /** No transcriber = the walkthrough ships without words. */
  transcriber?: Transcriber
  /** No polisher = the transcript ships as transcribed. */
  polish?: Polisher
  onProgress?: (p: StageProgress) => void
  signal?: AbortSignal
  /** Branding/wording for report.md and MANIFEST.txt. */
  report?: ReportOptions
  /** Contact sheet width in px. Default 2000 (Claude Code's display limit); 2576 suits a model fed through the API. */
  sheetWidth?: number
  /** Frame decoding: 'auto' (default) uses WebCodecs where it can and seeks otherwise. */
  frameEngine?: FrameEngine | 'auto'
  /** Put each take's own video in the file set. Default true. */
  includeVideo?: boolean
  /**
   * Pull keyframes and draw contact sheets. Default true. False when the video
   * itself is the deliverable and stills would only be storage: the takes
   * carry no frames and the stage never reports progress.
   */
  keyframes?: boolean
}

/** How the clip a platform reads is filed: name, MIME, recording time, crop. */
export interface ClipFacts {
  name: string
  /** MIME, as a File's `type` would say it. */
  type: string
  /** ms since epoch the clip was recorded (its mtime); 0 when unknown. */
  lastModified: number
  /** `lastModified` marks when the recording ended (a file's mtime), not when it began. */
  stampedAtEnd?: boolean
  crop?: FrameBox
}

/** What a platform's frame extractor hands back: the browser's `ExtractedFrames`, with any engine name. */
export type PlatformFrames = Omit<ExtractedFrames, 'engine'> & { engine: string }

/**
 * Everything in a distill that touches media. The browser's (WebCodecs,
 * `<video>`, canvas) is the default; `@dested/video-to-prompt/node` brings one
 * built on ffmpeg. The pipeline around it (order, rollback, the file set, the
 * report) is the same code for both.
 */
export interface MediaPlatform<C> {
  describe(clip: C): ClipFacts
  probe(clip: C, signal?: AbortSignal): Promise<{ durationMs: number; hasVideo: boolean }>
  /** 16 kHz mono, or null when there is no audible audio. */
  decodeAudio(clip: C, signal?: AbortSignal): Promise<Float32Array | null>
  /**
   * 16 kHz, each of the clip's first `count` channels on its own (1.7+), or
   * null when none is audible. Needed only by a transcriber that asks for
   * channels; throw when the clip has a different number.
   */
  decodeChannels?(clip: C, count: number, signal?: AbortSignal): Promise<Float32Array[] | null>
  extractFrames(clip: C, durationMs: number, opts: ExtractOptions): Promise<PlatformFrames>
  makeGrids(frames: GridFrame[], opts: GridOptions): Promise<Blob[]>
  /** The take's own video, when it travels in the file set. */
  video?(clip: C): Blob | undefined
  /** A content hash, handed to the transcriber as a cache key. */
  hash?(clip: C, signal?: AbortSignal): Promise<string | undefined>
  /**
   * Whether audio must be released before frames are read. The browser says
   * yes (a phone tab dies holding both); a platform with memory to spare may
   * start reading frames while the words are still coming.
   */
  audioFirst?: boolean
}

export interface DistillOutput {
  session: Session
  takes: Recording[]
  /** The whole file set: report.md, MANIFEST.txt, rec-NN/… — paths are walkthrough-relative. */
  files: OutputFile[]
  /** Same bytes as the `report.md` entry in `files`, for callers that want the text directly. */
  report: string
  manifest: string
  frameCount: number
  lineCount: number
  durationMs: number
  transcribed: boolean
  polished: boolean
  /** For each take, the position in `clips` it came from (takes are ordered by recording time). 1.4+. */
  order: number[]
}

/** The browser's media: WebCodecs or `<video>` seeking, canvas, OfflineAudioContext. */
export function browserPlatform(
  opts: Pick<DistillOptions, 'frameEngine' | 'includeVideo'> = {}
): MediaPlatform<ClipInput> {
  return {
    describe: (clip) => ({
      name: clip.file.name,
      type: clip.file.type,
      lastModified: clip.file.lastModified,
      ...(clip.crop ? { crop: clip.crop } : {}),
    }),
    // A picker UI already paid for the probe on iOS; the poster is for a picker screen, and nothing here shows one.
    probe: async (clip, signal) => clip.probe ?? probeClip(clip.file, { poster: false, signal }),
    decodeAudio: (clip, signal) => decodeMono(clip.file, { signal }),
    extractFrames: (clip, durationMs, extract) =>
      extractFrames(clip.file, durationMs, { ...extract, engine: opts.frameEngine }),
    makeGrids: (frames, grid) => makeGrids(frames, grid),
    video: (clip) => ((opts.includeVideo ?? true) ? clip.file : undefined),
    audioFirst: true,
  }
}

export async function distill(clips: ClipInput[], opts: DistillOptions): Promise<DistillOutput> {
  return distillWith(clips, browserPlatform(opts), opts)
}

/** `distill` over any platform's clips: the browser's files, or paths an ffmpeg platform reads. */
export async function distillWith<C>(
  clips: C[],
  platform: MediaPlatform<C>,
  opts: DistillOptions
): Promise<DistillOutput> {
  if (!clips.length) throw new Error('pick a clip first')
  const count = clips.length
  const now = Date.now()

  const stop = () => {
    if (opts.signal?.aborted) throw new CancelledError()
  }
  /** Cancellation travels as an error like any other; it is the one nothing may swallow. */
  const cancelled = (error: unknown): boolean => isCancelled(error, opts.signal)
  /** Local progress within one clip, scaled onto the whole run. -1 stays -1. */
  const report = (stage: DistillStage, clipIdx: number, local: number, detail?: string) => {
    const pct = local < 0 ? -1 : (clipIdx + Math.min(1, Math.max(0, local))) / count
    opts.onProgress?.({ stage, pct, detail })
  }
  const text = (path: string, body: string): OutputFile => {
    const contentType = contentTypeFor(path)
    return { path, blob: new Blob([body], { type: contentType }), contentType }
  }

  // Phones name clips unhelpfully but stamp them honestly, so recording order is
  // the file's own mtime. Clips that carry none keep the order they were picked in.
  const ordered = clips
    .map((clip, position) => {
      const facts = platform.describe(clip)
      return {
        clip,
        facts,
        crop: facts.crop,
        position,
        at: Number.isFinite(facts.lastModified) ? facts.lastModified : 0,
      }
    })
    .sort((a, b) => a.at - b.at || a.position - b.position)

  const session: Session = {
    id: crypto.randomUUID(),
    name: opts.title,
    slug: slugify(opts.title),
    createdAt: now,
    updatedAt: now,
    origin: '',
    recCount: clips.length,
  }

  const takes: Recording[] = []
  const files: OutputFile[] = []
  let transcribed = false
  let polished = false
  /** Where this take starts on the walkthrough's one clock: takes lay end to end, as in timeline.ts. */
  let axisStart = 0

  for (const [i, entry] of ordered.entries()) {
    stop()
    const facts = entry.facts
    const index = i + 1
    const dir = recDirName(index)
    const label = count > 1 ? `clip ${index} of ${count}` : facts.name

    // Reading a clip is the most expensive thing that happens before any real
    // work does — a minute per clip on an iPhone, because readying a blob-URL
    // video there is slow. A picker UI already paid it, so when it hands its
    // probe over the pipeline takes it rather than decoding the file twice.
    report('probe', i, -1, label)
    const probe = await platform.probe(entry.clip, opts.signal)
    const wantFrames = probe.hasVideo && (opts.keyframes ?? true)

    // Audio first, frames second, and in the browser the order is load-bearing
    // (a platform with memory to spare says `audioFirst: false` and may start
    // reading frames while the words are still coming). Decoding the
    // audio pulls the whole file in as an ArrayBuffer and then holds a Float32
    // channel of it — a spike measured in hundreds of MB on a long clip. Six
    // hundred JPEG blobs are a comparable pile. Overlapping the two is what kills
    // the tab, so the spike is taken and released before a single frame exists.
    let transcript: TranscriptSegment[] = []
    let heardLabel: string | undefined
    let heardSpeakers: Speaker[] | undefined
    let requestId: string | undefined
    if (opts.transcriber) {
      report('audio', i, -1, label)
      const wanted = opts.transcriber.channels
      let channels: Float32Array[] | null = null
      if (wanted && !platform.decodeChannels) {
        throw new Error(
          `the transcriber wants ${wanted} channels apart, and this platform can only hand over the mix`
        )
      }
      if (wanted)
        channels = (await platform.decodeChannels?.(entry.clip, wanted, opts.signal)) ?? null
      let audio = channels
        ? mixDown(channels)
        : wanted
          ? null
          : await platform.decodeAudio(entry.clip, opts.signal)
      if (audio) {
        report('transcribe', i, 0, label)
        const hash = await platform.hash?.(entry.clip, opts.signal)
        const heard = await opts.transcriber.run(audio, {
          sampleRate: SAMPLE_RATE,
          signal: opts.signal,
          onProgress: (fraction) => report('transcribe', i, fraction, label),
          clip: { name: facts.name, index, ...(hash ? { hash } : {}) },
          ...(channels ? { channels } : {}),
        })
        if (heard) {
          transcribed = true
          // Whatever the engine, a line is checked against the audio it claims:
          // Whisper answers silence with "Thank you.", and nobody said that.
          transcript = dropUnheard(Array.isArray(heard) ? heard : heard.segments, audio)
          if (!Array.isArray(heard)) {
            heardLabel = heard.label
            heardSpeakers = heard.speakers
            requestId = heard.requestId
          }
        }
        // Megabytes per minute of clip; the frames below need the room.
        audio = null
        channels = null
      }
    }
    stop()

    let takePolished = false
    if (transcript.length && opts.polish) {
      report('polish', i, -1, label)
      const cleaned = await opts.polish(transcript, { signal: opts.signal })
      // A cleanup pass that changes the line count would desync every timing;
      // refuse it rather than ship a transcript that disagrees with itself.
      if (cleaned && cleaned.length === transcript.length) {
        transcript = cleaned
        takePolished = true
        polished = true
      }
    }
    stop()

    // Keyframes and the contact sheets drawn from them are best-effort, and they
    // are the only stage that is. A decoder that will not step through a long
    // recording — the iOS case this exists for — costs the walkthrough its
    // stills; it must not cost the walkthrough. Video, transcript and report all
    // ship regardless, and the take degrades to zero frames.
    //
    // The rollback is the whole stage at once: half a set of frames with no
    // sheets would leave report.md citing grid files nobody wrote.
    let kept: RecordingFrame[] = []
    let sampled = 0
    let sampling: { engine: string; stepMs: number } | undefined
    const framesMark = files.length
    try {
      let frames: RecordingFrame[] = []
      let frameBlobs = new Map<number, Blob>()
      if (wantFrames) {
        const total = mmss(probe.durationMs)
        report('frames', i, 0, `0:00 of ${total}`)
        const extracted = await platform.extractFrames(entry.clip, probe.durationMs, {
          signal: opts.signal,
          narration: transcript,
          crop: entry.crop,
          onProgress: (fraction) =>
            report('frames', i, fraction, `${mmss(fraction * probe.durationMs)} of ${total}`),
        })
        frames = extracted.frames
        frameBlobs = extracted.blobs
        sampled = extracted.sampled
        sampling = { engine: extracted.engine, stepMs: extracted.stepMs }
      }
      stop()

      // Only frames whose JPEG exists ship, and the take carries only those — the
      // report's citations, the sheets and the counts then all describe what is
      // actually in the set.
      const gridFrames: GridFrame[] = []
      for (const frame of frames) {
        const blob = frameBlobs.get(frame.index)
        if (!blob) continue
        files.push({ path: `${dir}/${frame.file}`, blob, contentType: contentTypeFor(frame.file) })
        kept.push(frame)
        const base = frame.detail ? frameBlobs.get(frame.detail.of) : undefined
        gridFrames.push({
          blob,
          label: tileLabel(frame, axisStart),
          change: frame.change,
          ...(frame.detail && base ? { detail: { base, box: frame.detail.box } } : {}),
        })
      }
      // `files` owns every surviving blob now; the extractor's own map does not.
      frameBlobs = new Map()
      frames = []

      if (gridFrames.length) {
        report('sheets', i, 0, label)
        // Nine at a time in frame order — exactly how report.ts maps a frame to its sheet.
        for (const [n, sheet] of (
          await platform.makeGrids(gridFrames, { width: opts.sheetWidth })
        ).entries()) {
          const path = sheetFile(n + 1, `${dir}/`)
          files.push({ path, blob: sheet, contentType: contentTypeFor(path) })
        }
        // The sheets are drawn; these were only ever the source pixels.
        gridFrames.length = 0
      }
    } catch (error) {
      if (cancelled(error)) throw error
      files.length = framesMark
      kept = []
      sampled = 0
      sampling = undefined
      report('frames', i, 1, 'keyframes unavailable — shipping video + transcript')
    }
    stop()

    const container = containerFor(facts.type, probe.hasVideo)
    const startedAt = entry.at ? (facts.stampedAtEnd ? entry.at - probe.durationMs : entry.at) : now
    // Voices as the lines that survived carry them, with whatever the engine knew about each.
    const speakers = speakerStats(transcript, heardSpeakers)
    const take: Recording = {
      id: crypto.randomUUID(),
      sessionId: session.id,
      index,
      createdAt: startedAt,
      state: 'done',
      mime: facts.type,
      chunks: 0,
      meta: {
        startedAt,
        durationMs: probe.durationMs,
        sampled,
        ...(sampling ? { sampling } : {}),
        ...(sampling && entry.crop ? { crop: entry.crop } : {}),
        frames: kept,
        transcript,
        ...(transcript.length && opts.transcriber ? { transcriber: opts.transcriber.id } : {}),
        ...(transcript.length && (heardLabel ?? opts.transcriber?.label)
          ? { transcriberLabel: heardLabel ?? opts.transcriber?.label }
          : {}),
        ...(transcript.length && requestId ? { transcriberRequestId: requestId } : {}),
        ...(speakers.length ? { speakers } : {}),
        ...(takePolished ? { polished: true } : {}),
        events: [],
        videoFile: container.videoFile,
      },
    }
    takes.push(take)
    // Both are written even when the take has neither frames nor words — a
    // reader of the format counts on them existing.
    files.push(text(`${dir}/transcript.txt`, buildTranscriptTxt(take.meta)))
    files.push(text(`${dir}/recording.json`, buildRecordingJson(session, take, opts.report?.url)))
    const video = platform.video?.(entry.clip)
    if (video) {
      files.push({
        path: `${dir}/${container.videoFile}`,
        blob: video,
        contentType: container.contentType,
      })
    }
    axisStart += Math.max(probe.durationMs, MIN_SPAN_MS)
  }

  stop()
  // The summaries describe the whole set, so they go last — written from the
  // takes as shipped, not as recorded.
  opts.onProgress?.({ stage: 'build', pct: -1 })
  const reportMd = buildReport(session, takes, opts.report)
  const manifest = buildManifestTxt(session, takes, opts.report)
  files.push(text('report.md', reportMd))
  files.push(text('MANIFEST.txt', manifest))

  return {
    session,
    takes,
    files,
    report: reportMd,
    manifest,
    frameCount: takes.reduce((n, t) => n + t.meta.frames.length, 0),
    lineCount: takes.reduce((n, t) => n + t.meta.transcript.length, 0),
    durationMs: takes.reduce((n, t) => n + t.meta.durationMs, 0),
    transcribed,
    polished,
    order: ordered.map((entry) => entry.position),
  }
}
