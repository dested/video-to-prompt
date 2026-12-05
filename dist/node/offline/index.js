/**
 * Offline mode: Whisper on this machine's GPU (whisper.cpp + CUDA), a local
 * diarizer, nothing over the network. `offlineSetup` is the only part that
 * downloads; the rest only reads what it left in `offlineDir()`.
 */
export { DEFAULT_WHISPER_MODEL, isWhisperModel, offlineDir, offlinePaths, WHISPER_CPP_VERSION, WHISPER_MODELS, } from './catalog.js';
export { enforceOffline, isLoopback } from './guard.js';
export { assignSpeakers, diarize } from './diarize.js';
export { detectGpu, findToolchain, offlineSetup, } from './setup.js';
export { installedModels, offlineChecks, offlinePreflight } from './status.js';
export { heardFromCached, LOCAL_TRANSCRIBER_ID, localTranscriber, NOT_SEPARATED, promptFromTerms, whisperLanguage, } from './transcriber.js';
export { chunkBounds, WhisperEngine, wordsFromWhisper, } from './whisper.js';
