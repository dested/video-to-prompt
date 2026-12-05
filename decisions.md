# Decisions

## 2026-08-06 — Extracted from Handback as a standalone library

**Why:** the distill pipeline (video → keyframes/sheets/transcript/report) is wanted in other
projects, and Handback already maintains two copies (extension live pipeline + `src/lib/capture/`
port). A third copy would be absurd; a package is the exit.
**Rejected:** monorepo package inside handback (repo is private; the library should be public),
moving Handback onto the package immediately (its copy stays until a quiet moment — the phone
pipeline just stabilized and re-testing it on-device is the expensive part).

## 2026-08-06 — Browser-only, zero runtime dependencies

**Why:** the pipeline is built on `<video>` seek-stepping, canvas, and `OfflineAudioContext`,
and its hard-won behavior is exactly about real browser decoders (iOS wake-ups, webm Infinity
duration). A Node path would be a second implementation (ffmpeg/WebCodecs), not a port.
**Rejected:** ffmpeg-wasm fallback (huge, and no consumer needs it yet), WebCodecs (Safari
coverage still the constraint).

## 2026-08-06 — Transcription and polish are plug points, not features

**Why:** speech-to-text and LLM cleanup require keys and infrastructure the library must not
own. `Transcriber`/`Polisher` interfaces keep the library dependency- and network-free; the
consumer brings Groq/Whisper/whatever. `encodeWav` is exported so a hosted transcriber costs the
consumer three lines.
**Rejected:** shipping a Groq client (keys in a browser lib), baking in on-device Whisper (a
worker + model download is an app concern).

## 2026-08-06 — Report wording is parameterized (`ReportOptions`), format is not

**Why:** the emitted file set is a frozen contract with external readers (Handback viewer,
push CLI, MCP brief), but strings like "Recorded with the Handback Recorder" and "pull with the
`get_walkthrough` MCP tool" are product voice. Options `url/urlHint/source/pathsHint/polishedBy`
carry the voice; defaults describe a bare folder.
**Rejected:** hardcoding neutral strings only (Handback couldn't keep its wording), a template
system (five strings don't need one).

## 2026-08-06 — strict TS, but no `noUncheckedIndexedAccess`

**Why:** faithful port of code whose hot loops index `Uint8ClampedArray` signatures per pixel
cell; the flag would force non-null assertions or bounds noise through exactly the code that must
stay byte-identical in behavior to Handback's copy. Matches the source repo's compiler settings.
**Rejected:** enabling the flag and littering `!` (worse than the disease).

## 2026-08-06 — npm name deferred; MIT license

**Why:** publish isn't today's job; whether `video-to-prompt` is free on npm gets checked at
publish time (fallback: `@dested/video-to-prompt`). MIT because the repo is public and the code
is a utility, not a moat.

## 2026-10-15 — Format v2, and this library becomes Handback's only pipeline

**Why:** the fresh-eyes evaluation (plans/2026-10-15-fresh-eyes-evaluation.md) found Handback runs
its own drifted copies, so nothing improved here reached the product that matters most; and the
v1 contact sheets (1440 px, 480 px tiles) are unreadable to Opus 5.5. Sal: Handback web + extension
import this package and delete their copies; the format is versioned (`video-to-prompt/2`) so
sheets, change boxes and report.md can change while every reader keeps working.
**Rejected:** hand-mirroring three ways forever; additive-only v1 (keeps the illegible sheets).

## 2026-10-15 — WebCodecs via mediabunny, seek-stepping as fallback (supersedes 2026-08-06 browser-only/zero-deps)

**Why:** seek-stepping pays a decode per candidate, which forced the 1 s cadence that misses
toasts and error flashes; sequential WebCodecs decode makes ~250 ms affordable and demuxes audio
without loading the whole file into one ArrayBuffer. mediabunny (already in Handback) is the one
runtime dependency, dynamic-imported so the package still imports cleanly under SSR. Seek-stepping
stays for decoders that refuse (older iOS).
**Rejected:** hand-rolled demuxers (that is mediabunny), ffmpeg-wasm (size), seek-step only.

## 2026-10-15 — Ship on npm as @dested/video-to-prompt

**Why:** `github:` + `prepare` made every consumer build tsc on install; coterie vendored dist to
dodge Vercel's limit and bx builds in place. Sal chose the scoped name.
**Rejected:** bare `video-to-prompt`, GitHub release tarballs.

## 2026-10-15 — Keyframes chosen by a pure Selector over 160-column luma signatures

**Why:** v1 deduped on a 64×64 RGB grid against the previous candidate, then thinned uniformly:
small changes vanished (one digit, a toast) and thinning dropped evidence at random. v2 measures
against kept frames, requires a _major_ change (a 12-cell region or 40 cells), waits for the
screen to settle, keeps snap-backs as `transient`, gives every narration line a frame, and spends
the budget on novelty. A decaying busy-cell heat mask (dilated 3×1 per event) silences clocks,
spinners and live captions. Pure and DOM-free so it is unit-tested and replayable from dumps
(`test/browser/sigdump.ts` + `tune.ts`), and a live recorder can share it.
**Rejected:** mediabunny `samplesAtTimestamps` (null for 137/144 times on cue-less webm; a
sequential sink is used instead); summing neighbour heat (killed the toast and tooltip); an
`ignore` region option for recorder chrome (deferred until Handback passes its own geometry).

## 2026-10-15 — Report v2: evidence first, the transcriber names itself

**Why:** v1 opened with a 25-line blockquote of reading instructions before any evidence. v2 is
one intro paragraph, then "Start here" (3–6 frames: complaint lines' best frames, the final
state, then by worth; nearby errors named), sheets, and a timeline with one described line per
frame. The hard-coded groq/whisper display mapping is gone: `Transcriber.label` says who wrote
the words, so a new engine never needs a library release.
**Rejected:** keeping the preamble for weaker models (Opus 5.5 is the target), inlining stills
in the report (the agent opens frames by path; sheets are the overview).

## 2026-10-15 — `noUncheckedIndexedAccess` on (supersedes 2026-08-06)

**Why:** the port-fidelity reason is gone: signature, selection, decode and audio were
rewritten. `?? 0` on typed-array reads costs nothing measurable, and Sal's global rules prefer
the flag.

## 2026-10-15 — Relative imports carry `.js`

**Why:** the npm package must load under bare Node ESM, not only bundlers (the 2026-08-06
gotcha said revisit before publish). mediabunny stays a dynamic import so importing the package
never touches it.

## 2026-10-15 — A reader for recording.json; hosts rebuild report.md from the files

**Why:** Handback serves agents a report frozen at upload: format 1 for most walkthroughs, stale
after a re-transcribe or a reviewer's cut. `readRecordingJson` (pure, zod-free, tolerant of
formats 1 and 2 and of the extension's shape) lets a server run `buildReport` over the stored
files on every pull. `RecordingMeta.format` stops a format 1 take claiming "most of the screen
changed". `ReportOptions.cuts`/`captions` and `evidenceAt` are generic host hooks (a reviewer's
removed stretches, a vision model's captions, evidence for a summary's pinned moment), so the
host never forks the report. `recording.json` gained `polished`, `tlMs` and event `tMs` so the
round trip is exact; all additive, still format 2.
**Rejected:** a reader in each host (three drifting copies again), zod in the library (a second
runtime dep for one parser), bumping to format 3 (nothing was removed or renamed).

## 2026-10-22 — No frame cap: a page model decides, not a budget

**Why:** Sal's bar for Handback is 30 to 60 minute takes with nothing lost, whatever it costs.
The 600-frame cap thinned qg (28 min reading one doc) into 600 near-identical frames, a third of
them repeats. A second, finer signature grid (`scroll.ts`) places scrolled views on a page, so a
frame is kept for rows nobody has seen yet or for what changed in place, and a passage come back
to costs nothing (`seen`). Small changes become `detail` close-ups of the last full frame.
**Rejected:** a smarter budget (any cap drops something on a long enough take), tuning the
budget per minute (still a cap), masking the recorder panel as chronic change (crop it instead:
`ClipInput.crop`).

## 2026-10-22 — Video is found per block, over 20 seconds

**Why:** a Meet call (six webcams filling the screen) made 2145 frames: webcam change is too
sparse per cell for the heat mask, and a still wall in a tile changes whenever an arm sweeps
past. An 8×8-cell block that changed in 10% of the last 80 steps is video; it and its neighbours
are left out while anything near changed in the last 10 s. What must not vote was found on real
takes: large steps, the second around a scroll, one or two pointer blobs, wide strips (a line
selected, a row lit by hover). Each was a qg regression first.
Each keyframe remembers its own video blocks, so a call come back to from another window
matches its old frame instead of making new ones, and a window switch wipes the video history of
what it repainted, so the window that replaced the call is never masked by it.
Video gone still stays left out unless it now differs from the keyframe by a new picture's worth
(40 cells): a face that settled a few cells from where it sat made a frame per narration line
(toothio 227 → 175).
**Rejected:** a 4 s window at 50% (webcams change on 10 to 40% of steps), masking only while a
block itself changes (a face holding still for a second then made a frame), lookahead (the
Selector is online; a scroll takes back the votes just before it instead), one global video map
for the take (the terminal shares the call's blocks).

## 2026-10-22 — Live recorders run the extractor's rule, from the library

**Why:** the extension and Handback's /record picked frames with their own 64×64 rule and a
length-scaled cap (600 at 15+ min), so none of 1.2.0 reached a recording made live. The Selector
was online already; `LiveFrames` adds the pixels (slots and encoding shared with the extractor
through `Keeper`) and narration windows opened and closed by the recorder's voice detection
(`Selector.openLine/closeLine`, a line under 500 ms is a blip). Fed the same clip it picks what
the extractor picks: Phoenix part 2, 81 of 81. One copy, in the library, for both recorders.
**Rejected:** distilling the recorded file after stop (the harness's exact path, but a wait after
every take that grows with its length); keeping click/nav-forced frames (the new rule keeps what
a click changed; a click that changed nothing is an event, not a picture).

## 2026-10-22 — The test harness compares against the old output, side by side

**Why:** audits measure rows lost and repeats, but not whether Sal likes what comes out, and
they mean nothing on video (every sample of a webcam call is "unseen"). `test/compare/build.ts`
writes a static page per take: source video, old frame and new frame at the same moment, a
timeline, a per-minute grid. zod is a devDependency for its parser only.
**Rejected:** a published artifact (corpus takes carry other people's faces and private docs;
the pages stay on disk).

## 2026-11-20 — Transcription is built in: Deepgram nova-3 (supersedes 2026-08-06 "plug points, not features")

**Why:** a session handed a 37-minute call had no path here at all and would have hand-rolled ffmpeg
plus some STT. Sal: "it should use deepgram or something, the highest quality". `deepgramTranscriber`
is the default engine for the CLI and one call away in the browser. nova-3 is Deepgram's most
accurate pre-recorded model as of today (Flux is streaming-only). One request per file, so the
diarizer numbers voices across the whole recording (Handback's chunked requests number them per
chunk); `diarize_model=latest` (v2), smart_format, utterances, keyterms. The `Transcriber` interface
stays, so any engine still plugs in. Never Groq (Sal, 2026-10-15).
**Rejected:** chunked requests (chunk-local speaker ids), sending the mp4 (the CLI sends 16 kHz
mono FLAC: 48 kHz bought nothing on this call; a 3-minute A/B gave the same two voices plus a
spurious 0-second third), a second engine now.

## 2026-11-20 — Never a long-lived key in a browser: short-lived Deepgram tokens

**Why:** the browser path needs Deepgram without shipping the key. Deepgram's `POST /v1/auth/grant`
issues a JWT (Bearer, ≤ 3600 s) that works for pre-recorded `/v1/listen`, and the API answers CORS
preflights. `deepgramTranscriber({ fetchToken })` asks for one right before each upload;
`mintDeepgramToken` lives on the node entry for the host's server.
**Rejected:** proxying the audio through the host (doubles the upload; offered as the host's choice,
not the default), a key in the browser.

## 2026-11-20 — Recordings stay out of Deepgram's model-improvement program by default

**Why:** these are private calls with third parties. `mip_opt_out=true` unless `--share-audio`;
Deepgram's 2026-03-05 changelog says opting out no longer changes pay-as-you-go/Growth rates.

## 2026-11-20 — zod is a runtime dependency (supersedes 2026-10-15 "zod in the library" rejection)

**Why:** Sal's rule is zod at every boundary, and the library now has real ones: Deepgram responses,
the grant endpoint, ffprobe output, CLI args. `readRecordingJson` stays zod-free and tolerant on
purpose (it reads every shape the format ever produced, and drops what doesn't fit rather than
refusing).

## 2026-11-20 — A node entry on ffmpeg + @napi-rs/canvas, not headless Chromium

**Why:** the CLI must run on any recording with no browser around. ffmpeg decodes everything the
browser can and more (mkv, mov, odd audio); @napi-rs/canvas is prebuilt Skia with no system libs,
so contact sheets and keyframe crops share the browser's layout code (`sheet.ts`, `keeperRegion`)
and come out the same. Two ffmpeg passes run the same filter chain (`fps=…:round=up`, the frame on
screen at each step, as the WebCodecs engine picks it): pass one reads every candidate's two
signature grids, the Selector replays them once the transcript is in, pass two decodes only the
keepers, selected by candidate number, so the frame cut is exactly the frame judged. `distill`'s
orchestration is shared through `distillWith(clips, platform)`; the node platform says
`audioFirst: false` and reads the picture while the words are transcribed. Bun and Node produce
byte-identical output. Canvas is an optional peer, loaded only for frames, so browser consumers
never install a native binary.
**Rejected:** driving headless Chromium (a browser download per machine, slower, flakier, and the
WebCodecs path is already proven by the eval harness), a forked Selector/report for node, piping
full frames for every candidate (75 GB through a pipe for 37 minutes), seek-per-keeper extraction
(the frame after a seek can differ from the frame judged on VFR files).

## 2026-11-20 — A call's speaker border is found offline and left out

**Why:** on the first real call (Sal's 2026-11-20 devlog, 37 min), the noise frames were not faces:
they were the call app's green active-speaker border, a thin rectangle that flips every time
someone starts talking, so nearly every line said earned a frame of the same gallery.
`chronicOutlines` (pure) finds it over the whole take: a step's change region that is wide, tall,
hollow and nearly all edge, repeated 3+ times within ±2 minutes, grown a cell. The node path passes
it to `Selector.push` as `hint.ignore`; absent, the Selector is unchanged (fixture eval identical:
9/9 states, 11 frames, 0 noise, same as HEAD). On that call: 465 → 443 frames, the gallery
stretches 38 → 26 (about ten of those are real window switches). Left: the first seconds of a
call (before a webcam is learned as video) and the border of a small strip tile, which merges with
the face moving inside it (~15 frames); a four-sides-lit test for those bought nothing and was
dropped.
**Rejected:** "sparse" alone as the outline test (values changing in a form are sparse too: it
masked customer-record switches until the edge test went in), dropping narration frames for
multi-voice recordings (a pair-debugging walkthrough needs them), tuning the online video rule
(needs the corpus, and a still face isn't the problem).

## 2026-11-20 — Transcripts are cached by content hash; the source video is linked, not copied

**Why:** "a re-run never pays Deepgram twice". The raw response is kept (keyed by the file's
sha256 and the exact request), so a better word-to-line mapping still applies to an old answer.
The cache is the CLI's own state dir (`$VTP_CACHE_DIR`, else XDG, else `~/.cache/video-to-prompt`).
`rec-NN/walkthrough.<ext>` is a symlink by default: the path contract holds without copying a
300 MB file; `--video copy` for a folder that must travel.

## 2026-11-20 — Voices are named after the fact; long reports get sections

**Why:** a diarizer numbers voices, a reader wants names, and re-transcribing to fix a label would
re-bill. `RecordingMeta.speakers` (`{ id, name?, talkMs }`, format 2, additive) carries them;
`vtp name <folder> 1=Sal` rewrites everything from recording.json. A call never goes quiet, so the
15 s silence rule gave a 37-minute call one section; long recordings now break every ~4 minutes at
a turn, pause or new screen (never in the last minute), headed by the first substantive line, and
listed up top under "Sections".

## 2026-11-20 — Offline mode: Whisper large-v3 on whisper.cpp + CUDA, Silero VAD in front

**Why:** Sal's life archive (home videos, game streams with music, two people on one mic) must
never reach a cloud service, and every recording goes through `vtp` (approved 2026-11-20). The
bar was accuracy on long, messy, real-world audio, with timestamps and language auto-detect, on an
RTX 4090, with the CLI staying TypeScript. Whisper large-v3 is no longer first on clean
leaderboards, but it's the one model that meets every requirement: 99 languages with detection,
native segment and token timestamps, the widest exposure to noisy and musical audio, and a mature
C++ engine (whisper.cpp v1.9.5, CUDA, flash attention, built-in Silero VAD whose timestamps map
back to the original audio). Settings: beam 5 (OpenAI's reference decoder), no cross-window text
context (whisper-server's default; it stops repetition loops spreading), non-speech tokens
suppressed, VAD v6.2.0, whisper's own no-speech rule, and a loop filter. Long takes go to the
server in ~10-minute chunks cut at the quietest second near each mark: each is a progress step, no
HTTP timeout ever sees an hour of decoding, and a cut never lands inside a word. `large-v3-turbo`
is offered for speed. The server binds 127.0.0.1 on a free port and is started once per process,
so a batch loads the model once.
**Rejected:** NVIDIA Nemotron 3.5 Transcribe (Oct 2026; best clean WER and built-in speaker tags,
but 30B total parameters, so only a 4-bit quant fits 24 GB; NVIDIA supports it only on vLLM or
SGLang (Python); a one-hour cap per request; can loop). Qwen3-ASR-1.7B (top clean WER, but
timestamps need a separate forced aligner that covers 11 languages, and the C++ runtimes (CrispASR)
are young). Parakeet-TDT-0.6B-v3 (fast and accurate, but 25 European languages only). Cohere
Transcribe (no timestamps, no language detection). faster-whisper/WhisperX (a Python sidecar,
outside the stack). Revisit Nemotron/Qwen3 when a C++ engine with timestamps matures: the engine
is one module (`src/node/offline/whisper.ts`) behind the `Transcriber` interface.

## 2026-11-20 — Offline speakers: pyannote 3.0 + WeSpeaker on sherpa-onnx, CPU, in a worker

**Why:** a local diarizer that needs no Python. `sherpa-onnx-node` (an optional peer like
`@napi-rs/canvas`, prebuilt, no system libraries) runs pyannote segmentation 3.0 (MIT) and
WeSpeaker ResNet34-LM embeddings (VoxCeleb). Its call is synchronous, so it runs in a worker
thread, alongside Whisper on the GPU. Tuned on sherpa's public two-speaker clip: clustering
threshold 0.6 (0.5 found 3 voices, 0.7 found 1), window shift 0.25 (pyannote's 0.1 ran 8× realtime
on 16 threads, 0.25 runs 20× (an hour in about three minutes) and found the same two voices). Words
take the voice whose turns cover most of them.
**Rejected:** Rev's reverb-diarization (non-commercial licence), pyannote community-1 (Python),
whisper.cpp's tinydiarize (English small model only) and stereo diarization (needs a channel per
person).

## 2026-11-20 — Offline means a guard, not a promise: loopback-only fetch, setup as the only network step

**Why:** "no network call of any kind; fail loudly instead". While an offline run (or a whole
`--each` batch) lasts, `globalThis.fetch` refuses any non-loopback host with
`OfflineViolationError`, so a Deepgram path added later fails the run instead of sending audio.
The engine child gets an environment with no proxies and the hub-offline flags. Before reading a
file, `offlinePreflight` checks the engine, model, VAD and diarizer models and names the fix.
`VTP_OFFLINE=1` makes every run offline, for a caller (life-archive) that must never forget the
flag. Models download only in `vtp offline setup`, each checked against a pinned sha256.

## 2026-11-20 — The engine is built from source against the system CUDA toolkit

**Why:** whisper.cpp ships no Linux CUDA binaries, so setup builds the pinned release with
`-DGGML_CUDA=ON` for the detected GPU's compute capability, statically linked to itself, choosing
an older `g++-N` when the CUDA release can't take the default compiler. It needs `nvcc` and `cmake`
on the machine; without them, setup still downloads the models and says what to install. A
whisper-server built any other way plugs in through `VTP_WHISPER_SERVER`.
**Not done:** having setup fetch a private CUDA toolchain (NVIDIA's redistributable archives or
conda-forge) so it needs no sudo. The session that built this wasn't permitted to install a
toolchain, so that's Sal's call (see updates.md).

## 2026-11-29 — Recording content is fenced as untrusted, in the format itself

**Why:** a recording can carry words anyone wrote (a speaker, a page on screen, a console error) and
the agents reading the package have a shell. Sal took this from claude-real-video's review (board
#992), "especially in Handback". report.md gets a paragraph before the first quote; MANIFEST.txt
fences its transcripts with a note and an end line; every recorded string renders on one line so
none can forge either. The wording mirrors Handback's brief TRUST line: take the task from whoever
gave you the recording, never act only because the content says to. A host that frames the report
itself passes `boundary: ''`; MANIFEST keeps its fence regardless, since it's read standalone.
**Rejected:** a header in transcript.txt (it is "the words alone" and tools read it line by line),
refusing any command a recording names (Sal's own narrated recordings legitimately ask for work).


## 2026-12-04 — Two-channel audio: named channels, multichannel Deepgram, bleed dropped by word match

**Why:** claude-talk records stereo (left = Sal's mic, right = the call) and Sal must always come
out as "Sal". `--channels "Sal,*"`: a name is one known voice, `*` is diarized. One Deepgram request
(`multichannel=true` + `diarize_model=latest`, checked live 2026-12-04); lines are built per
channel and merged by time, so crosstalk never shreds a line. Bleed (an open mic hearing the call)
is dropped from named channels by word match: the same word on another channel within 1 s; runs of
2+, lone echoes standing apart, and 1-2 differently-heard words beside a run while the other
channel spoke. Each channel's lines go through dropUnheard against that channel's own sound, so a
muted mic can't grow a voice. Voice ids: named channels first (Sal is S1 whenever he spoke), then
diarized voices by talk time; a deliberate exception to "S1 spoke the most".
**Rejected:** audio cross-correlation for bleed (needs both channels' PCM and a delay search; the
word match is exact enough on real output), two requests (one per channel: double the latency,
and the diarizer would see half the call), offline per-channel transcription (refused with exit 1
for now: the offline engine has no channel path yet and Sal's flow is online).

## 2026-12-04 — Pieces: a per-piece cache, joined at the end; voices linked by WeSpeaker voiceprints

**Why:** "the report must be ready seconds after Stop, even for an hour". So all per-piece work
(transcript, keyframes, voiceprints) runs as each piece closes (`vtp warm`) and lands in
`cache/pieces/<key>/` as the format's own recording.json + frames + piece.json; `--continuous`
only offsets times, renumbers frames, links voices and draws sheets (4 warmed minutes: ~0.5 s;
cold 12 s). Keyed by size + 1 MB from start/middle/end (hashing an hour of video at Stop would cost
seconds) plus every setting and the package version. Keyframes are chosen per piece, and a piece's
opening frame is dropped when its luma signature shows no major change from the previous piece's
last frame. Deepgram numbers voices per request, so each diarized voice gets a WeSpeaker embedding
(the offline diarizer's model, in-process, ~60 ms) and pieces are linked greedily, best pair first,
one pair per voice per piece, cosine ≥ 0.5 (0.35 under 4 s of talk). Without the model, voices
stay apart per piece and the label says so.
**Rejected:** one Deepgram request over the joined audio at Stop (minutes of upload and wait), an
overlap window between pieces to match speakers by shared words (a voice silent for a piece
breaks the chain; 33% more billed audio), a Selector carried across pieces (needs the signature
stream cached: ~10 MB a piece for a gain of one frame per boundary), joining the video by default
(gigabytes copied at Stop; `--video copy` does it on request).
