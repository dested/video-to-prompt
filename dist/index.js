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
export * from './types.js';
export { browserPlatform, distill, distillWith, } from './distill.js';
export { channelsSpec, dropBleed, mixDown, parseChannels, } from './channels.js';
export { channelsLabel, cleanKeyterms, DEEPGRAM_GRANT_URL, DEEPGRAM_LISTEN_URL, DEEPGRAM_MODEL, deepgramError, deepgramParams, deepgramResponseSchema, deepgramTranscriber, linesFromWords, matchKeytermCase, parseDeepgram, transcriptFromChannels, transcriptFromDeepgram, } from './deepgram.js';
export { nameSpeakers, rankByTalk, speakerStats, speakerTag } from './speakers.js';
export { chronicOutlines } from './outline.js';
export { drawSheet, sheetBatches, sheetLayout, } from './sheet.js';
export { probeClip } from './probe.js';
export { candidateTimes, extractFrames, frameBudget, readSignature, } from './frames.js';
export { detailCrop, holdSize, keeperRegion } from './keeper.js';
export { LIVE_STEP_MS, LiveFrames } from './live.js';
export { openFrameSource, } from './decode.js';
export { diffSignatures, LUMA_TOL, SIG_COLS, sigRows, signatureFromRgba, unionBox, } from './signature.js';
export { isMajor, MAJOR_REGION, MAJOR_TOTAL, Selector, } from './select.js';
export { makeGrids, SHEET_WIDTH } from './grids.js';
export { decodeMono, encodeWav, encodeWavChannels, SAMPLE_RATE, } from './audio.js';
export { dropUnheard } from './unheard.js';
export { abortable, CancelledError, isCancelled, throwIfAborted } from './cancel.js';
export { containerFor, contentTypeFor } from './container.js';
export { buildManifestTxt, buildRecordingJson, buildReport, buildTranscriptTxt, evidenceAt, rankFrames, sheetFile, whereOnScreen, } from './report.js';
export { readRecordingJson } from './read.js';
export { framePos, linePos, partSpans, totalMs } from './timeline.js';
export { dateTime, hhmm, mmss, mmssFile, pad2, recDirName } from './format.js';
export { slugify } from './slug.js';
