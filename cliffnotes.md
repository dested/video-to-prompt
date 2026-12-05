# video-to-prompt — CliffNotes

> Living map of the project. Read this before any coding session.
> Last updated: 2026-12-04 (1.7.0 channels + pieces). Why → `decisions.md` · log → `updates.md`.

## What this is

Turns any recording (a call, a narrated screen recording, a voice memo) into an agent-ready
prompt package: a speaker-labelled transcript (Deepgram nova-3, built in), keyframes chosen for
evidence, contact sheets with what changed outlined, and a `report.md`/`MANIFEST.txt` pair
written for a model (Opus 5.5) to read. Format `video-to-prompt/2`. Three ways in, one pipeline:
the **`vtp` CLI** (any file on disk, ffmpeg + @napi-rs/canvas), the **node entry**
`@dested/video-to-prompt/node`, and the **browser entry** `.` (WebCodecs/canvas). Extracted
2026-08-06 from Handback's `src/lib/capture/`; v2 (2026-10-15) is meant to become Handback's
only pipeline (see Status); 1.4 (2026-11-20) adds transcription, the CLI and the node entry;
1.5 (2026-11-20) adds **offline mode** (`vtp --offline`: Whisper on the local GPU, a local diarizer,
no network) and batches (`--each`); 1.7 (2026-12-04) adds **two-channel audio** (`--channels "Sal,*"`:
mic left named, call right diarized, bleed dropped) and **recordings in pieces** (`vtp warm <piece>`
as each closes, then `--continuous` joins them as one take in about a second), for claude-talk's
tray recorder (W:\code\claude-talk).

**`vtp` is installed in WSL** as `~/.local/bin/vtp` (`exec bun /w/code/video-to-prompt/src/cli/vtp.ts`,
like `board`). Any agent handed a recording runs `vtp <file> --json`. The Deepgram key is
`DEEPGRAM_API_KEY` in this repo's `.env` (gitignored, from Sal's `keys` vault, fp 9606a1f9a577);
transcripts are cached in `~/.cache/video-to-prompt` (`deepgram/`, `offline/`). Offline mode's engine and
models live in `~/.local/share/video-to-prompt/offline` (`VTP_OFFLINE_DIR`), filled by `vtp offline setup`;
models are downloaded there, the engine isn't built yet (needs the CUDA toolkit + cmake, see Status).

Public repo **github.com/dested/video-to-prompt**; npm name **`@dested/video-to-prompt`**
(1.1.4 prepared, not yet published: needs Sal's `npm login`). Until then consumers install the
git tag (`github:dested/video-to-prompt#v1.1.4`): each `vX.Y.Z` tag is a release-only commit off
main with `dist/` force-added, because bun won't run `prepare` for git deps.

## Quick Reference

- **Type-check:** `bun run typecheck` (src, then `test/tsconfig.json` over tests + harness). Must pass
- **Tests:** `bun run test` (`bun test test/unit test/node`): signature, Selector scenarios, report
  goldens (snapshots in `test/unit/__snapshots__/`; refresh with `--update-snapshots`, then READ the
  diff), Deepgram mapping/transcriber (fake fetch), voices, sections, outlines; `test/node`: CLI exit
  codes, `vtp name`, and an ffmpeg end-to-end (skipped without ffmpeg)
- **CLI from source:** `bun run vtp -- <file> --json` or the installed `vtp`; `vtp doctor` checks
  ffmpeg, canvas, the key (fingerprint), the cache and offline mode; `vtp doctor --offline` exits 0
  only when an offline run will work
- **Offline:** `vtp offline setup` (idempotent; the only offline step that downloads), then
  `vtp --offline [--no-speakers] [--each] <file...>`. Tests drive a fake engine
  (`test/node/fake-whisper-server.ts` via `VTP_WHISPER_SERVER`, sparse model files); the real
  diarizer test runs with `VTP_TEST_TWO_SPEAKERS=<two-voice wav>`
- **Selector replay over a real file:** dump with the node path (`readSignatures`), replay with
  `replaySelector` (src/node/frames.ts) — a 37-min call replays in ~30 s, no ffmpeg needed after the dump
- **Build:** `bun run build` → `dist/` (ESM + d.ts via tsc, `.js` imports, loads under bare Node)
- **Fixture eval:** `bun test/browser/fixtures.ts` (needs ffmpeg) once, then
  `bun test/browser/eval.ts [--ref HEAD --label v1] [--ref '' --label v2]`: headless Chromium,
  states caught vs ground truth, noise frames, wall time. Outputs in `test/.runs/<label>/`.
  Bar: 9/9 states, 11 frames, 0 noise (HEAD and 1.4 agree)
- **Rule tuning without a browser:** `bun test/browser/sigdump.ts …` dumps signature streams to
  `test/.runs/sig/`; `bun test/browser/tune.ts <file.sig> --truth … --narration …` replays Selector
- **Format:** `bun run prettier` (no semicolons, single quotes, width 100, matches Handback)

## Stack

TypeScript (strict + `noUncheckedIndexedAccess`) · runtime deps **mediabunny** (`^1.61.0`, always
dynamic-imported) and **zod** (Deepgram, ffprobe, CLI boundaries) · optional peer
**@napi-rs/canvas** (node entry only, dynamic-imported for frames) · browser APIs (WebCodecs,
`<video>`, canvas, `OfflineAudioContext`, `createImageBitmap`) · node entry: ffmpeg/ffprobe
(`VTP_FFMPEG`/`VTP_FFPROBE` override). No DOM at module scope, so `.` imports cleanly under SSR.
Optional peer **sherpa-onnx-node** (offline diarizer, dynamic-imported in a worker). Offline engine:
whisper.cpp v1.9.5 built with CUDA by `vtp offline setup` (a child process on 127.0.0.1).
devDeps: typescript, @types/bun, @napi-rs/canvas, sherpa-onnx-node, playwright-core (eval harness),
prettier, rimraf.

## Directory structure

```
src/
  index.ts       Browser entry (`.`): the public surface
  distill.ts     THE orchestrator: `distillWith(clips, MediaPlatform)` (describe/probe/decodeAudio/
                 extractFrames/makeGrids/video/hash, `audioFirst`); `distill` = browserPlatform.
                 Transcriber (id + label, run gets `clip.hash`)/Polisher plug points (a transcriber
                 may return { segments, label, speakers, requestId }); DistillOutput.order maps
                 takes → clips. Transcriber.channels + MediaPlatform.decodeChannels hand a
                 transcriber each channel apart (ctx.channels; `audio` is their mix)
  channels.ts    Pure: ChannelRole ("Sal,*" → named | voices), parseChannels, dropBleed (word match
                 across channels within 1 s), mixDown
  deepgram.ts    Built-in engine, browser-safe: deepgramParams (nova-3, diarize_model=latest,
                 smart_format, utterances, keyterms, mip_opt_out), zod response schema,
                 linesFromWords (turn/pause/sentence breaks, ranks by talk time),
                 transcriptFromDeepgram, deepgramTranscriber({ apiKey | fetchToken, cached,
                 onResponse, onHeard, encode, channels }), mintDeepgramToken (exported from ./node
                 only); transcriptFromChannels (multichannel response → lines per channel, bleed
                 dropped, per-channel dropUnheard, named voices first) + ChannelVoice
  speakers.ts    speakerStats, rankByTalk, speakerTag (name or S1), nameSpeakers
  outline.ts     chronicOutlines: offline mask of outlines that keep flipping (call speaker border),
                 fed to Selector.push(…, { ignore })
  sheet.ts       DOM-free contact-sheet layout + drawing over a structural SheetContext<I>
                 (grids.ts and node/canvas.ts both draw through it)
  types.ts       FORMAT = 'video-to-prompt/2' + the recording shapes (Recording, RecordingMeta,
                 RecordingFrame with change/held/transient, FrameBox, TranscriptSegment, Session…)
  probe.ts       Container-first probe via mediabunny (duration, size, poster via WebCodecs);
                 falls back to the <video> path (webm Infinity hack)
  decode.ts      openFrameSource: WebCodecs sequential sink (latest frame ≤ each time) or seek-
                 stepping; withFallback switches mid-stream if WebCodecs throws
  signature.ts   160-column luma grid (rows by aspect), diffSignatures → changed/regions/box
  select.ts      Selector: PURE keyframe rule (major change, settle, transient, dedup, narration
                 anchors, beat, final frame, busy-cell heat mask, per-block video mask, page
                 model over scroll grids, parked views, detail picks). No DOM
  scroll.ts      matchShift (band + vertical shift between scroll grids), residualAt (rows
                 changed in place), changedInPlace
  frames.ts      extractFrames: candidates (250 ms webcodecs / 1 s seek) → signature → Selector;
                 only keepers become JPEGs. candidateTimes, frameBudget (deprecated cap)
  keeper.ts      Keeper: the Selector's three slots + JPEG encode (whole screen ≤1920, detail
                 crop ≤1600 from a ≤3840 hold), keeperRegion/holdSize (shared with node),
                 detailCrop, toRecordingFrame. Shared by both
  live.ts        LiveFrames: the same rule on a running screen share. push(t, <video>) every
                 LIVE_STEP_MS (250), openLine/closeLine from the recorder's voice detection,
                 store(key, jpeg) per keep, frames() → numbered 1..N + blob key
  grids.ts       Browser contact sheets (decode bitmaps → sheet.ts → JPEG)
  audio.ts       decodeMono via mediabunny AudioSampleSink, 30 s resample chunks, AAC priming trim,
                 decodeAudioData fallback; encodeWav (16-bit PCM)
  unheard.ts     dropUnheard: PURE gate over any engine's lines vs the audio they claim (nothing
                 audible > −70 dBFS; stock phrase ≥ 4 s with < 15% of it 10 dB over the room; no
                 words). distill runs it before polish
  report.ts      The format's writers: report.md (Start here / sheets / Timeline), MANIFEST.txt,
                 transcript.txt, recording.json; rankFrames, evidenceAt, whereOnScreen;
                 ReportOptions voice + host hooks (cuts ✂, captions `shows:`, `boundary`);
                 the untrusted fence: report.md's evidence-not-instructions paragraph, MANIFEST's
                 fenced transcripts (`--- end of transcripts ---`), recorded text rendered one-line
  read.ts        readRecordingJson: recording.json (format 1 or 2, extension shape) → Recording,
                 so a server/CLI can rebuild report.md. Pure, zod-free, tolerant
  media.ts       Offscreen <video> plumbing: readyVideo/seekTo/toJpeg, iOS wake-ups, signals
  cancel.ts      CancelledError, throwIfAborted, isCancelled, abortable
  timeline.ts    The unified axis: partSpans laid end to end, linePos/framePos (tl override)
  container.ts   videoFile name + contentType from the arriving MIME; contentTypeFor(path)
  format.ts      pad2/recDirName/mmss/mmssFile/dateTime/hhmm (filename-grade, frozen)
  slug.ts        slugify
  node/          The node entry (`@dested/video-to-prompt/node`), Node 20+ or Bun:
    index.ts     exports
    ffmpeg.ts    probeFile (ffprobe, zod), decodeAudioFile (f32le 16 kHz), encodeFlac,
                 readSignatures (pass 1: fps=…:round=up, both grids via fd 3), readCandidates
                 (pass 2: same chain + select by candidate n, full-size RGBA)
    frames.ts    replaySelector (slots → candidate numbers, outline hint), extractFromSignatures
    canvas.ts    @napi-rs/canvas boundary (dynamic import, MissingDependencyError): NodeKeeper,
                 makeGridsNode, canvasReady
    platform.ts  nodePlatform (MediaPlatform<NodeClip>): starts pass 1 at probe, hash for the
                 cache, start time from the file name (timeInName) else mtime − duration
    pieces.ts    The piece cache (cache/pieces/<key>/: recording.json + frames/ + piece.json):
                 processPiece/warmPiece (distillWith on one clip, no sheets, then WeSpeaker voiceprints
                 per diarized voice), quickHash (size + 1 MB start/middle/end), pieceSettings (key)
    continuous.ts distillContinuous (pieces → one take folder), mergePieces (pure: offsets, frame
                 renumber + boundary dedupe, cut lines rejoined), linkVoices (pure: names, then
                 voiceprints greedily, cosine ≥ 0.5), pieceStem
    distill.ts   distillFiles (out folder, Deepgram + FLAC + cache, or `offline` / a shared
                 `transcriber` (FileTranscriber.heard → TakeSummary), video link/copy/none,
                 vtpReportOptions), rebuildFolder + parseSpeakerNames (`vtp name`/`vtp report`)
    env.ts       DEEPGRAM_API_KEY: env, then the package's .env (PACKAGE_ROOT); fingerprint
    cache.ts     transcript cache by sha256(file hash + request), per engine (`deepgram`, `offline`)
    errors.ts    VtpError(hint) / UsageError (exit 2) / MissingDependencyError, MissingKeyError (3) /
                 OfflineViolationError (1)
    offline/     Offline mode (exported from ./node):
      catalog.ts   pinned assets (whisper.cpp tag, Whisper models + sha256, Silero VAD, pyannote +
                   WeSpeaker), offlineDir/offlinePaths (VTP_OFFLINE_DIR, VTP_WHISPER_SERVER)
      setup.ts     offlineSetup: GPU (nvidia-smi), toolchain (nvcc/cmake/host g++), build, sha-checked
                   downloads, engine check on the GPU; detectGpu, findToolchain
      status.ts    offlineChecks (doctor; never loads a model), offlinePreflight (throws the fix)
      whisper.ts   WhisperEngine (whisper-server child on a free loopback port, /health, /inference
                   verbose_json, zod), wordsFromWhisper (tokens → words, drops [Music]/loops/no-speech),
                   chunkBounds (~10 min cuts at the quietest second)
      diarize.ts   diarize (worker thread) + assignSpeakers (pure); diarize-core.ts is the one
                   sherpa-onnx-node boundary (threshold 0.6, window shift 0.25; voiceEmbeddings for
                   piece voiceprints, in-process); diarize-worker.ts
      transcriber.ts localTranscriber: the offline Transcriber (lazy engine shared by a batch, diarizer
                   in parallel, cache space `offline`, label says "speakers not separated (offline)")
      guard.ts     enforceOffline (loopback-only fetch, stacks), offlineChildEnv
  cli/vtp.ts     The `vtp` bin: main (distill; --offline, --each/--skip-existing NDJSON, --channels,
                 --continuous), warm <piece>, name,
                 report, doctor [--offline], offline [setup], token; --help each, --json, stderr
                 progress, exit codes 0/1/2/3/130
test/
  tsconfig.json  Typechecks tests + harness + src (allowImportingTsExtensions, bun types)
  unit/          bun tests: helpers.ts (synthetic signatures, replay), signature/select/report/unheard,
                 deepgram (fake fetch), voices (names, sections), outline, offline (tokens → words,
                 chunking, speaker assignment, guard), channels (spec, multichannel mapping, bleed,
                 silent channels, the transcriber's request)
  node/          pieces.test.ts: mergePieces/linkVoices, CLI checks, warm → --continuous e2e with a
                 counting fake Deepgram (ffmpeg); node.test.ts: vtp helpers, `vtp name`, CLI exit codes, ffmpeg end to end;
                 offline.test.ts + fake-whisper-server.ts: offline batch/cache/guard/preflight e2e
  browser/       Playwright harness: fixtures.ts (builds the Ledgerly fixture + truth/narration),
                 harness-core.ts/run.ts (distill in headless Chromium; --crop), eval.ts,
                 sigdump.ts (--cols/--rows for the scroll grid), tune.ts, live.ts + live-page.ts
                 (LiveFrames fed a clip by seeking a <video>; Phoenix part 2: 81/81 picks match)
  compare/       build.ts: static side-by-side viewer (source video, old vs new frames, timeline,
                 per-minute grid) from two packages of one recording
  .fixtures/ .runs/   generated, gitignored
plans/           dated working docs (fresh-eyes evaluation)
dist/            build output (gitignored)
```

## Key types & flow

`distillWith(clips, platform, opts)` per clip: probe → decodeAudio → `transcriber.run()` (with
`clip.hash`) → dropUnheard → `polish()` → extractFrames (narration windows passed in) → makeGrids
→ per-take files (speakers from the lines); then report.md + MANIFEST.txt over the whole set.
Returns `DistillOutput`. `distill` = the browser platform; `distillFiles` = the node platform plus
writing the folder, re-rendering report.md with `vtpReportOptions`, and placing the video. The
library makes network calls only through a transcriber (Deepgram's is built in).

Node frames: probe starts pass 1 (signatures) in the background; transcription runs meanwhile;
extractFrames awaits pass 1, replays the Selector with the transcript's windows and the
`chronicOutlines` hint, then pass 2 decodes only the kept candidate numbers and NodeKeeper cuts
them. A 37-min 1080p call: ~95 s wall, ~1.8 GB peak RSS.

Inside extractFrames: `openFrameSource` yields frames at `candidateTimes`; each is drawn small,
read to a `Signature`, pushed into `Selector`, which answers `hold`/`keep`/`drop`/`refetch`
actions over two slots (`pending`, `anchor`). The extractor holds at most a couple of full-size
frames and encodes only keepers.

## Gotchas & hard rules

- **The recording shapes and the emitted file set are a FORMAT.** Readers exist outside this repo
  (Handback viewer, `cli/push.ts`, MCP brief formatter, extension, bx). Format 2 only _adds_
  fields; keep it that way or bump the format. Paths `rec-NN/frames/NN-mmss.jpg`,
  `grids/grid_NN.jpg` are contract.
- **Handback still carries its own drifted copy** until the migration lands. Don't fix bugs there
  by hand; move it onto this package.
- **Audio before frames, always.** `distill` releases the audio spike before extracting a frame.
- **Keyframes are best-effort.** Both engines failing degrades the take to zero frames;
  video/transcript/report still ship. The rollback is the whole stage.
- **Grid batching must match report.ts's `sheetOf`**: nine per sheet, meta order.
- **The polish hook edits words, never timings.** Same line count back or it's discarded.
- **Selector changes go through the evals.** Run `bun run test` and the fixture eval (9/9 states,
  10 frames, 0 noise is the bar); replay the real dump with `tune.ts` (11 frames). Synthetic
  fixtures must not be periodic (a stripe pattern repeats and reads as A-B-A).
- **mediabunny's `samplesAtTimestamps` returns null on cue-less MediaRecorder webm.** decode.ts
  uses a sequential `samples(from)` sink on purpose.
- **Never import mediabunny statically.** It is dynamic-imported in decode/probe/audio so the
  package imports under SSR and bare Node.
- **Relative imports carry `.js`**: needed for bare-Node ESM consumers.
- **Report snapshot tests pin `process.env.TZ = 'UTC'`**: dateTime/hhmm are local-time.
- **`.` must never import node: modules or @napi-rs/canvas.** Node-only code lives in `src/node/`
  and `src/cli/`; `mintDeepgramToken` is defined in deepgram.ts (plain fetch) but exported only
  from `./node`. Public `.d.ts` must not reference @napi-rs/canvas types (it's an optional peer).
- **Both passes of the node extractor must run the identical filter chain** (`candidateChain`):
  frame n of pass 2 is frame n of pass 1 only because of that.
- **The CLI only replaces folders it wrote** (report.md + MANIFEST.txt present); it removes only
  rec-NN/, report.md and MANIFEST.txt there.
- **Offline runs never touch the network.** `enforceOffline()` wraps the whole run (the CLI wraps a
  batch, `distillFiles({ offline })` wraps itself); a new network path must not exist there. Models
  download only in `vtp offline setup`. A new pinned asset needs its real sha256 (HF's
  `x-linked-etag`, GitHub's asset digest), never a guessed one.
- **The offline cache key includes every setting that changes the words** (model sha, language,
  prompt, beam, VAD, diarizer settings): change a default and the key must change with it.
- **Never print the Deepgram key.** env.ts returns it; everything user-facing shows `fingerprint`.
- **Nothing touches the DOM at module scope.** Handback's server imports the package for
  `readRecordingJson`/`buildReport`; keep the index importable under Bun/Node.
- **Recorded text is untrusted and renders one-line.** Speech, names, captions and error messages go
  through `oneLine`/`truncate`, so nothing in them can open a heading, a section or forge MANIFEST's
  `--- end of transcripts ---`. A new place that prints recorded text uses them too.
- **The piece cache key carries the package version.** A piece made by another version is made
  again (Deepgram's raw answer is still cached, so it costs no billing). A new setting that changes
  a piece's result goes into `pieceSettings`.
- **`--continuous` takes pieces in the order given**, not by mtime; the joined take's frame
  filenames carry the joined clock. Without `--video copy` there is no video in rec-01; the report
  points at the pieces (so `vtp name` on that folder lists the video as "(not copied)").
- **recording.json round-trips.** `buildRecordingJson` → `readRecordingJson` → `buildReport` must
  equal the in-memory report (unit-tested). A new field the report reads needs writing too.

## Status

- **Done (2026-08-06)**: extracted from Handback; pluggable transcribe/polish; ReportOptions.
- **Done (2026-10-15)**: v2. WebCodecs engine via mediabunny with seek fallback,
  250 ms cadence, signature + Selector, readable 2000 px sheets with change boxes, report v2
  (Start here, errors beside frames, log/speech wording), container-first probe, chunked audio,
  cancellation, 36 unit tests, fixture eval harness, README, package renamed. Fixture 9/9 states
  (v1 6/9); real clip 2.6 s (v1 33.3 s); 5-min sparse-keyframe webm 22 s (v1 358 s).
  Review page: https://claude.ai/artifact/NbTveyzKvZNgdSqka4Z1nG
- **Done (2026-10-15)**: v2 committed (`1a1930c`), tag `v1.0.0`; 1.1.0 adds the recording.json
  reader and host hooks for Handback's server-side brief; 1.1.1–1.1.2 fixes found on real walkthroughs
  and by the brief eval (line → frame pointer, change-note wording); 1.1.3 adds `keyframes: false`
  and a transcriber-reported engine label for Handback's web capture; 1.1.4 stops promising change
  outlines on frames a live recorder kept (no `sampling`).
- **In progress**: the Handback migration (MCP brief, web capture, extension), per
  `W:\code\handback\plans\2026-10-15-video-to-prompt-v2-and-brief.md`.
- **Waiting on Sal**: `npm login` + publish; bx (`narration: 'log'`, drop `wording.ts`) and
  coterie (npm package instead of vendored dist).
- **Done (2026-11-20)**: 1.4.0: Deepgram transcription built in (CLI and browser via short-lived
  tokens), the `vtp` CLI + node entry (ffmpeg, @napi-rs/canvas), voices with names, sections for
  long recordings, the call speaker-border mask. Acceptance on Sal's 37-min call in
  `W:\junk\video-to-prompt\2026-11-20-devlog\`.
- **Done, engine unverified (2026-11-20)**: 1.5.0 offline mode, `--each` batches, `vtp offline
  setup`. Models are in `~/.local/share/video-to-prompt/offline/models`; whisper.cpp isn't built
  because this machine has no `nvcc`/`cmake` and the building session wasn't permitted to install
  them. Next: `sudo apt install cuda-toolkit cmake` (NVIDIA's ubuntu2604 repo), `vtp offline setup`,
  then measure speed on a public/synthetic clip and check wordsFromWhisper against real output.
- **Done (2026-11-29)**: 1.6.0, recording content fenced as untrusted; `main` and tag `v1.6.0` pushed
  (the tag also carries 1.5.0, which was never tagged). Handback's own fence shipped the same day
  (its 933c54f, live); it still pins v1.3.1, so its downloaded report.md has no fence paragraph until
  it moves to v1.6.0 (pass `boundary: ''` for the brief, which has its own TRUST line).
- **Done (2026-12-04)**: 1.7.0, two-channel audio (`--channels`) and recordings in pieces (`vtp warm`,
  `--continuous`) for claude-talk's tray recorder; `main` and tag `v1.7.0` (release commit 61990dd)
  pushed. Consumers pin `github:dested/video-to-prompt#v1.7.0`.
- **Done (2026-12-04)**: 1.7.0, `--channels`, `vtp warm`, `--continuous` for claude-talk. E2E media
  and outputs in `W:\junk\video-to-prompt\2026-12-04-channels\` (flite voices, 4 × 1-min NVENC
  pieces): warmed join 0.5-0.7 s, cold 12.4 s. Not yet seen on a real meeting (real bleed, real
  voices across an hour). Offline + `--channels` refused (exit 1). The piece cache is never pruned.
- **Open**: recorder chrome (Handback's side panel, floating bar) still causes noise frames on
  real clips; an `ignore`-regions option waits for Handback to pass its own geometry.
- **Open**: Deepgram's diarizer merges voices that share a room mic (Sal's call: 2 voices for ~4
  people). The first seconds of a call (before a webcam is learned as video) still make a few
  face frames. The Selector replay is ~3 ms a candidate (a third of a long run's wall time).
