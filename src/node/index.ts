/**
 * @dested/video-to-prompt/node — the same pipeline on a server or a terminal:
 * ffmpeg reads the media, @napi-rs/canvas draws (loaded only when frames are
 * wanted), Deepgram transcribes with the key this process holds, or, offline,
 * Whisper runs on this machine's GPU and nothing leaves it. The `vtp`
 * CLI is a thin shell over `distillFiles` and `rebuildFolder`.
 *
 * Node 20+ or Bun. Never import this from a browser bundle; `.` is the
 * browser entry.
 */

export {
  channelsOfflineError,
  deepgramRequest,
  distillFiles,
  fileDeepgramTranscriber,
  parseSpeakerNames,
  rebuildFolder,
  vtpReportOptions,
  type DistillFilesOptions,
  type DistillFilesResult,
  type FileTranscriber,
  type RebuildResult,
  type SpeakerNames,
  type TakeHeard,
  type TakeSummary,
  type VideoMode,
  type VtpProgress,
} from './distill.js'
export {
  hashFile,
  mimeFor,
  nodePlatform,
  type NodeActivity,
  type NodeClip,
  type NodePlatformOptions,
} from './platform.js'
export {
  concatMedia,
  decodeAudioChannels,
  decodeAudioFile,
  encodeFlac,
  ffmpegVersion,
  probeFile,
  readCandidates,
  readSignatures,
  type NodeProbe,
  type PassOptions,
  type SignatureStream,
} from './ffmpeg.js'
export {
  extractFromSignatures,
  replaySelector,
  type NodeExtracted,
  type Replayed,
} from './frames.js'
export { canvasReady, jpegSignature, makeGridsNode, NodeKeeper, type RgbaFrame } from './canvas.js'
/** Recordings that arrive in pieces (1.7+): warm each piece as it closes, join them at the end. */
export {
  distillContinuous,
  linkVoices,
  mergePieces,
  pieceStem,
  type LinkedVoices,
  type Merged,
  type MergeInput,
  type PieceSummary,
  type VoiceRef,
} from './continuous.js'
export {
  PIECE_FORMAT,
  pieceSettings,
  piecesDir,
  processPiece,
  quickHash,
  warmPiece,
  type Piece,
  type PieceOptions,
  type PieceRecord,
  type PieceVoice,
  type WarmResult,
} from './pieces.js'
export {
  fingerprint,
  findDeepgramKey,
  KEY_HINT,
  PACKAGE_ENV,
  PACKAGE_ROOT,
  parseDotenv,
  requireDeepgramKey,
  type ResolvedKey,
} from './env.js'
export { cacheDir, readCached, transcriptKey, writeCached, type CacheSpace } from './cache.js'
export {
  MissingDependencyError,
  MissingKeyError,
  OfflineViolationError,
  UsageError,
  VtpError,
} from './errors.js'
/** Offline mode: Whisper on the local GPU, a local diarizer, nothing over the network. */
export * from './offline/index.js'
/** Server side of the browser path: trade the key for a short-lived token a browser may hold. */
export { mintDeepgramToken } from '../deepgram.js'
