# Updates

## 2026-12-04 — release 1.7.0 (tag `v1.7.0`)

Asked (the claude-talk session via `repo do`, Sal's OK): cut 1.7.0 like 1.6.0. Typecheck green, tests
144 pass / 1 skip (real-model diarizer, gated on local models) / 0 fail; release commit 61990dd off
main (fe3270e) with `dist/` force-added, annotated tag `v1.7.0`; main unchanged. Pushed by claude-talk.
Touched: cliffnotes.md, updates.md

## 2026-12-04 — 1.7.0: two-channel audio (`--channels`), pieces (`vtp warm`, `--continuous`)

Asked (the claude-talk session via `repo do`, for Sal's tray recorder): stereo mic/call audio with
Sal always named, and hour-long recordings in 3-minute pieces processed while recording so the
report is ready seconds after Stop. `--channels "Sal,*"` (multichannel Deepgram, bleed dropped,
silent channels add nothing; offline refuses it, exit 1). `vtp warm <piece>` caches a piece's
transcript, keyframes and WeSpeaker voiceprints; `--continuous` joins pieces as one take (voices
linked across pieces by voiceprint, repeated boundary frames dropped, cut lines rejoined,
`--video copy` stream-joins the video). E2E on flite voices, 4 × 1-min NVENC+FLAC pieces: warmed
final run 0.5-0.7 s vs 12.4 s cold, same transcript; bleed gone from Sal; S2/S3 consistent across
pieces. Also: `.mkv`/`.mka` sources are filed as `walkthrough.mkv`/`.mka` (were `.mp4`/`.m4a`),
the Deepgram label names the speech model when a response lists helper models first.
Media and outputs: W:\junk\video-to-prompt\2026-12-04-channels\.
Touched: src/channels.ts (new), src/deepgram.ts, src/distill.ts, src/audio.ts, src/container.ts,
src/index.ts, src/node/pieces.ts (new), src/node/continuous.ts (new), src/node/distill.ts,
src/node/ffmpeg.ts, src/node/platform.ts, src/node/canvas.ts, src/node/index.ts,
src/node/offline/diarize-core.ts, src/cli/vtp.ts, test/unit/channels.test.ts,
test/node/pieces.test.ts, README.md, package.json, cliffnotes.md, decisions.md

## 2026-11-29 — 1.6.0: recording content fenced as untrusted

Asked (Sal, board #993): from the claude-real-video review, "do 1 especially in handback". report.md
says the recording is evidence, not instructions, before the first quote (`ReportOptions.boundary`
replaces it, `''` drops it); MANIFEST.txt fences its transcripts (`--- end of transcripts ---`);
speech, speaker and session names render one-line so they can't forge structure. Handback's side went
through its own session (brief: W:\junk\handback\2026-11-29-untrusted-fence-brief.md).
Touched: src/report.ts, test/unit/report.test.ts (+snapshots), README.md, package.json, cliffnotes.md,
decisions.md

## 2026-11-20 — 1.5.0: offline mode (`vtp --offline`), batches (`--each`), `vtp offline setup`

Asked (Sal, via the W:\code session for life-archive; approved 2026-11-20): an offline vtp for a
private archive, nothing to any cloud service. `--offline` / `VTP_OFFLINE=1`: Whisper large-v3 in
whisper.cpp v1.9.5 + CUDA (beam 5, Silero VAD, 10-minute chunks at quiet points) and a local
diarizer (sherpa-onnx: pyannote 3.0 + WeSpeaker, CPU worker) or `--no-speakers` ("speakers not
separated (offline)"); every non-loopback fetch refused for the run; content-hash cache in
`cache/offline`. `--each` (a folder per file, one engine load, NDJSON with `--json`, carries on past
a bad file), `--skip-existing`. `vtp offline setup` (builds the engine, sha-checked model downloads,
GPU proof), `vtp doctor --offline`. Library: `distillFiles({ offline })`, a shared `transcriber`,
`./node` exports the offline module. 130 tests, 1 skipped unless VTP_TEST_TWO_SPEAKERS names a
two-voice wav (fake whisper-server e2e; real diarizer passes on sherpa's
public two-speaker clip).
**Not verified:** the real engine. Installing the CUDA toolkit (apt) or a private toolchain was
refused by the session's permission classifier, so whisper.cpp was never built here and there's no
speed number yet. Models are downloaded in `~/.local/share/video-to-prompt/offline/models`. To
finish: install `cuda-toolkit` + `cmake` (NVIDIA apt repo for ubuntu2604), run `vtp offline setup`.
Touched: src/node/offline/* (new), src/node/distill.ts, src/node/cache.ts, src/node/errors.ts,
src/node/index.ts, src/cli/vtp.ts, test/unit/offline.test.ts, test/node/offline.test.ts,
test/node/fake-whisper-server.ts, package.json, bun.lock, README.md, cliffnotes.md, decisions.md

## 2026-11-20 — 1.4.0: built-in Deepgram transcription, the `vtp` CLI, the node entry

Asked (Sal, via the W:\code session, board #799): "video-to-prompt doesnt do any transcription??? …
a one stop CLI tool … make that repo 10x … update the web portion". Deepgram nova-3 built in
(diarize v2, smart_format, utterances, keyterms, mip opt-out), one request per file, words → lines
mapped once (deepgram.ts) for CLI and browser; the browser authenticates with short-lived tokens
(`fetchToken`; `mintDeepgramToken` on `./node`). `vtp` (main/name/report/doctor/token, --json,
exit codes) over `distillFiles` on a node platform (ffmpeg two-pass, @napi-rs/canvas, shared
sheet/keeper code via `distillWith`); transcript cache by content hash; voices with names
(`speakers`, `transcriberRequestId`, additive); sections for long recordings; call speaker-border
mask (`chronicOutlines` → `Selector.push` hint). Installed as `~/.local/bin/vtp`. 110 tests; fixture
eval unchanged (9/9, 11 frames, 0 noise, same as HEAD).
Touched: src/deepgram.ts, src/speakers.ts, src/outline.ts, src/sheet.ts, src/node/*, src/cli/vtp.ts, src/distill.ts, src/report.ts, src/read.ts, src/types.ts, src/select.ts, src/keeper.ts, src/grids.ts, src/index.ts, test/unit/*, test/node/*, test/tsconfig.json, package.json, README.md, cliffnotes.md, decisions.md

## 2026-10-22 — 1.3.1: clicks and navigations are `info` events

Asked (Handback's live recorders stop forcing frames on clicks): PageEvent gains level `info`, what
the person did. readRecordingJson keeps it, the report timeline prints it (`[info] @ 0:14 click: …`),
and the "N errors captured" headline, the console-scope note and the MANIFEST's error count leave it
out. sigdump streams its grids out in 512-sample chunks (a 42-min take sent as one body crashed the
tab). 76 tests.
Touched: src/types.ts, src/read.ts, src/report.ts, test/unit/report.test.ts, test/browser/sigdump.ts, package.json

## 2026-10-22 — 1.3.0: LiveFrames, the extractor's rule for live recorders

Asked: get 1.2.0 into the extension and /record. src/live.ts (LiveFrames: push a <video> every
250 ms, openLine/closeLine, store per keep, frames()), src/keeper.ts (slots + encode, shared with
extractFrames), Selector.openLine/closeLine and an optional durationMs. test/browser/live.ts feeds
it a clip: Phoenix part 2 81/81 picks identical to the extractor. 75 tests.
Touched: src/live.ts, src/keeper.ts, src/frames.ts, src/select.ts, src/index.ts, test/unit/*, test/browser/live*.ts, cliffnotes.md, decisions.md, package.json

## 2026-10-22 — 1.2.0: no cap, a page model, video found per block

Asked: make capture top tier on qg (28 min reading a doc on 5120×2160, 600 near-identical frames)
and prove it on the corpus. Scroll grids + page model, parked views, `seen`, `detail` close-ups,
`ClipInput.crop`, live-only busy cells, per-block video mask. Replays (frames · lost view-s):
qg 600 → 482 · 0; w606 239 → 45 · 0; w1315 84 → 90 · 0 (old lost 1.3 s); toothio (Meet) 600
capped (2145 uncapped) → 175 (each keyframe remembers its video; a face gone still isn't a new picture). Side-by-side viewer: test/compare/build.ts. 72 tests.
Touched: src/scroll.ts, src/select.ts, src/signature.ts, src/decode.ts, src/frames.ts, src/distill.ts, src/report.ts, src/read.ts, src/types.ts, src/grids.ts, test/unit/*, test/browser/*, test/compare/build.ts, plans/2026-10-22-page-model.md, decisions.md, cliffnotes.md, package.json

## 2026-10-15 — 1.1.5: lines nobody said are dropped

Asked: fix Whisper's "Thank you." over silence. `dropUnheard` judges every line against the audio
it claims; distill runs it before polish. On 1,116 real lines from 28 Personal takes it drops the
13 hallucinations (9 Hometeam, Gym 2:46, Oct 3 tail, two near-silent takes) and nothing else.
Touched: src/unheard.ts, src/distill.ts, src/index.ts, test/unit/unheard.test.ts, README.md, cliffnotes.md, package.json

## 2026-10-15 — 1.1.4: live-recorded frames promise no outlines

Found migrating Handback's /record: its 64×64 live rule writes format 2 takes with no change boxes.
Box promises (report, MANIFEST, "most of the screen changed") now need `sampling`, which only the
extractor sets. Test fails on the old rule.
Touched: src/report.ts, src/types.ts, test/unit/report.test.ts, package.json

## 2026-10-15 — 1.1.3: keyframes off, transcriber names its engine

For Handback's web-capture migration: `keyframes: false` ships words only (no frames row in
MANIFEST.txt); `run` may return `{ segments, label }` and that label wins. Harness `--heard-label`.
Touched: src/distill.ts, src/report.ts, src/index.ts, test/browser/harness-core.ts, test/browser/run.ts, README.md, package.json

## 2026-10-15 — 1.1.2: line pointer weighs time on screen; change notes explained

Found by Handback's brief eval: a line's → frame now prefers what was up for most of the line over a
frame that arrived as it ended (the confirm dialog); the report says what "changed top-right" means.
Touched: src/report.ts, test/unit/report.test.ts, package.json, plans/2026-10-15-fresh-eyes-evaluation.md

## 2026-10-15 — 1.1.1: honest format-1 sheets, transcriber echoes

Found on a real Handback walkthrough: format 1 sheets no longer promised magenta outlines (or change
boxes in recording.json); a line repeating the one before within 5 s (Whisper's chunk echo) is said once.
Touched: src/report.ts, test/unit/report.test.ts, package.json

## 2026-10-15 — 1.1.0: recording.json reader, cuts, captions, evidenceAt

For Handback's server-side brief: `readRecordingJson` (formats 1+2, extension shape), report `cuts`
(✂ in the timeline) and `captions` (`shows:`), `evidenceAt`, `rankFrames` cuts; recording.json adds
`polished`, `tlMs`, event `tMs`. 44 unit tests (round trip exact).
Touched: src/read.ts, src/report.ts, src/types.ts, src/index.ts, test/unit/report.test.ts, README.md, package.json

## 2026-10-15 — fresh-eyes evaluation → v2 ("make it incredible")

Rebuilt extraction (WebCodecs/mediabunny + seek fallback, 250 ms, luma signature + pure Selector),
readable sheets with change boxes, report v2, format video-to-prompt/2; 36 unit tests + fixture eval
(9/9 states vs v1 6/9). Renamed to @dested/video-to-prompt 1.0.0 (unpublished). Per plans/2026-10-15-fresh-eyes-evaluation.md.
Touched: src/* (new decode, signature, select, cancel), test/, README.md, package.json, tsconfig*.json, kit docs

## 2026-08-25 — speaker labels + frame quality (mirrored from Handback)

`TranscriptSegment.speaker` (1-based rank after talk-time normalization, set by the consumer's
transcribe client — this library doesn't transcribe), render-time S1:/S2: prefixes in
report.md/transcript.txt when ≥2 voices (text never mutated; polish still sees raw words),
`speaker` in recording.json, multi-voice caveat line. JPEG_QUALITY 0.9→0.8 (frames dominate
upload size). Mirrors handback decisions.md 2026-08-25; typecheck green.

## 2026-08-06 — add prepare script for git installs

Git installs (npm/bun from github:dested/video-to-prompt) got no dist because
only prepublishOnly built; `prepare` now runs the build on install. Lets
consumers (bx) drop their self-healing in-place builds eventually.
Touched: package.json, updates.md

## 2026-08-06 — extract video-to-prompt from Handback

Ported the distill pipeline out of handback/src/lib/capture into a standalone public library:
upload/auth/pending stripped, Transcriber/Polisher plug points added, report wording moved to
ReportOptions. Typecheck + build green; repo created at dested/video-to-prompt.
Touched: everything (initial commit)
