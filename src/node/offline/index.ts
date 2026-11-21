/**
 * Offline mode: Whisper on this machine's GPU (whisper.cpp + CUDA), a local
 * diarizer, nothing over the network. `offlineSetup` is the only part that
 * downloads; the rest only reads what it left in `offlineDir()`.
 */

export {
  DEFAULT_WHISPER_MODEL,
  isWhisperModel,
  offlineDir,
  offlinePaths,
  WHISPER_CPP_VERSION,
  WHISPER_MODELS,
  type OfflinePaths,
  type WhisperModel,
} from './catalog.js'
export { enforceOffline, isLoopback } from './guard.js'
export { assignSpeakers, diarize, type Turn } from './diarize.js'
export {
  detectGpu,
  findToolchain,
  offlineSetup,
  type GpuInfo,
  type SetupEvent,
  type SetupOptions,
  type SetupResult,
  type SetupStep,
} from './setup.js'
export { installedModels, offlineChecks, offlinePreflight, type OfflineCheck } from './status.js'
export {
  heardFromCached,
  LOCAL_TRANSCRIBER_ID,
  localTranscriber,
  NOT_SEPARATED,
  promptFromTerms,
  whisperLanguage,
  type LocalHeardInfo,
  type LocalTranscriber,
  type LocalTranscriberOptions,
} from './transcriber.js'
export {
  chunkBounds,
  WhisperEngine,
  wordsFromWhisper,
  type WhisperEngineOptions,
  type WhisperResponse,
} from './whisper.js'
