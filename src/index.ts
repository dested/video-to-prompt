/**
 * video-to-prompt — distill a recording (a narrated screen recording, a call,
 * a voice memo) into an agent-ready prompt package. This entry is the
 * browser's: the pipeline decodes through WebCodecs (via mediabunny, loaded on
 * first use) with `<video>` seeking as the fallback, canvas, and
 * OfflineAudioContext; it imports cleanly under SSR and bare Node for the pure
 * parts (report writers, recording.json reader, Deepgram mapping).
 * `distill()` is the front door; `deepgramTranscriber()` the built-in speech
 * engine (give it `fetchToken` in a browser). Servers and the `vtp` CLI use
 * `@dested/video-to-prompt/node`.
 */

export * from './types.js'
export {
  browserPlatform,
  distill,
  distillWith,
  type ClipFacts,
  type DistillOptions,
  type DistillOutput,
  type Heard,
  type MediaPlatform,
  type PlatformFrames,
  type Polisher,
  type TranscribeFn,
  type Transcriber,
} from './distill.js'
export {
  channelsSpec,
  dropBleed,
  mixDown,
  parseChannels,
  type ChannelRole,
  type TimedWord,
} from './channels.js'
export {
  channelsLabel,
  cleanKeyterms,
  DEEPGRAM_GRANT_URL,
  DEEPGRAM_LISTEN_URL,
  DEEPGRAM_MODEL,
  deepgramError,
  deepgramParams,
  deepgramResponseSchema,
  deepgramTranscriber,
  linesFromWords,
  matchKeytermCase,
  parseDeepgram,
  transcriptFromChannels,
  transcriptFromDeepgram,
  type ChannelTranscript,
  type ChannelVoice,
  type DeepgramHeard,
  type DeepgramOptions,
  type DeepgramResponse,
  type DeepgramTranscriberOptions,
  type DeepgramTranscript,
  type DeepgramWord,
  type EncodedAudio,
  type FetchLike,
} from './deepgram.js'
export { nameSpeakers, rankByTalk, speakerStats, speakerTag } from './speakers.js'
export { chronicOutlines } from './outline.js'
export {
  drawSheet,
  sheetBatches,
  sheetLayout,
  type SheetContext,
  type SheetLayout,
  type SheetTile,
} from './sheet.js'
export { probeClip, type ClipProbe, type ProbeOptions } from './probe.js'
export {
  candidateTimes,
  extractFrames,
  frameBudget,
  readSignature,
  type ExtractOptions,
  type ExtractedFrames,
} from './frames.js'
export { detailCrop, holdSize, keeperRegion, type Decorate } from './keeper.js'
export { LIVE_STEP_MS, LiveFrames, type LiveFrame, type LiveFramesOptions } from './live.js'
export {
  openFrameSource,
  type FrameEngine,
  type FrameSource,
  type OpenOptions,
  type SourceFrame,
} from './decode.js'
export {
  diffSignatures,
  LUMA_TOL,
  SIG_COLS,
  sigRows,
  signatureFromRgba,
  unionBox,
  type CellBox,
  type ChangeRegion,
  type DiffOptions,
  type SigDiff,
  type Signature,
} from './signature.js'
export {
  isMajor,
  MAJOR_REGION,
  MAJOR_TOTAL,
  Selector,
  type Box,
  type NarrationWindow,
  type Pick,
  type PickReason,
  type SelectAction,
  type SelectorOptions,
  type Slot,
} from './select.js'
export { makeGrids, SHEET_WIDTH, type GridFrame, type GridOptions } from './grids.js'
export {
  decodeMono,
  encodeWav,
  encodeWavChannels,
  SAMPLE_RATE,
  type DecodeOptions,
} from './audio.js'
export { dropUnheard, type TimedLine } from './unheard.js'
export { abortable, CancelledError, isCancelled, throwIfAborted } from './cancel.js'
export { containerFor, contentTypeFor, type ClipContainer } from './container.js'
export {
  buildManifestTxt,
  buildRecordingJson,
  buildReport,
  buildTranscriptTxt,
  evidenceAt,
  rankFrames,
  sheetFile,
  whereOnScreen,
  type Evidence,
  type RankedFrame,
  type ReportCut,
  type ReportOptions,
} from './report.js'
export { readRecordingJson, type ReadTake } from './read.js'
export { framePos, linePos, partSpans, totalMs, type PartSpan } from './timeline.js'
export { dateTime, hhmm, mmss, mmssFile, pad2, recDirName } from './format.js'
export { slugify } from './slug.js'
