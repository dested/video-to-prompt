# video-to-prompt

Turn any recording into an **agent-ready prompt package**: a call, a narrated screen recording, a
voice memo, a screen capture. Out comes a speaker-labelled transcript, the keyframes that matter,
contact sheets with what changed outlined, and a `report.md` written for a model to read. It puts
evidence first and everything on one timeline, and every path is relative, so the folder moves as
one unit.

Three ways in, one pipeline and one format (`video-to-prompt/2`):

- **`vtp`**, the CLI: a file on disk in, the folder out. Transcribes with Deepgram, reads frames
  with ffmpeg. For agents and terminals.
- **`@dested/video-to-prompt/node`**: the same thing as a library, plus a server helper that mints
  short-lived Deepgram tokens for browsers.
- **`@dested/video-to-prompt`**, the browser entry: WebCodecs (via
  [mediabunny](https://mediabunny.dev), loaded on first use) with `<video>` seek-stepping as the
  fallback. It handles the inputs that fight back: iOS Safari's reluctant decoders, MediaRecorder
  webm with no duration and no cues, Android pickers that hand over files with no MIME type.

## The `vtp` CLI

```sh
vtp call.mp4 --terms "Steven,DaySmart,LUCY" --json      # a call: who said what, plus what was shared
vtp part1.webm part2.webm -o ./bug-report                # several takes, laid end to end on one clock
vtp memo.m4a --no-frames                                 # audio only: transcript and report
vtp name ./call-vtp 1=Sal 2=Steven                       # name the voices (never re-bills)
vtp doctor                                               # ffmpeg, canvas, the key, the cache
vtp --offline memo.m4a                                   # Whisper on your own GPU, nothing leaves
```

It reads anything ffmpeg reads (mp4, mov, mkv, webm, m4a, wav, mp3, flac, ogg). Progress goes to
stderr; `--json` prints one result object on stdout (`ok`, `out`, `report`, duration, frames,
lines, speakers, transcriber, Deepgram request ids, billed minutes, wall time). Exit codes: 0 done,
1 failed, 2 bad usage, 3 something missing (ffmpeg, `@napi-rs/canvas`, the key), 130 interrupted.
Every error says what to do next. `vtp <command> --help` covers each command.

- **Transcription**: Deepgram's most accurate pre-recorded model (`nova-3`), one request per file
  so voices are numbered across the whole recording, with diarization, smart formatting,
  utterances and keyterm prompting (`--terms`). The audio goes up as 16 kHz mono FLAC. Recordings
  are kept out of Deepgram's model-improvement program unless you pass `--share-audio`.
- **The key**: `DEEPGRAM_API_KEY` from the environment, else the `.env` beside this package (found
  from where the code lives, never the working directory). Never printed; `vtp doctor` shows a
  fingerprint.
- **Cache**: answers are kept by the file's content hash and the exact request, in
  `$VTP_CACHE_DIR` or `~/.cache/video-to-prompt`. A re-run with the same options never bills
  twice; `--no-cache` forces a fresh one.
- **Voices** are numbered by talk time (S1 spoke the most). `vtp name <folder> 1=Name` rewrites the
  report, transcripts and `recording.json` with names, without transcribing again.
- **Output**: `--out`, else `$VTP_OUT_DIR/<title>`, else `./<title>-vtp`. A previous `vtp` folder
  there is replaced; anything else is refused. The source video is symlinked in at
  `rec-NN/walkthrough.<ext>` (`--video copy|none`).
- **Speed**: the picture is read while the words are transcribed. A 37-minute 1080p call takes
  about a minute and a half.

### Two-channel audio: `--channels`

```sh
vtp meeting.mka --channels "Sal,*" --json                # left = Sal's mic, right = the call
```

For a recorder that keeps the local mic and the system audio apart (stereo: left mic, right
call). One entry per channel, left first: a **name** means one known voice (every word on that
channel is theirs, so the report always calls them by name), `*` means anyone (the diarizer
numbers the voices, and `vtp name` still names them). One Deepgram request with
`multichannel=true` plus diarization, cached like any other. Named voices come first (Sal is S1),
then the diarized ones by talk time.

- **Bleed**: a mic without headphones hears the call. A run of words on a named channel that
  another channel said within about a second is dropped from the named channel (so is a lone
  echoed word standing apart, and a word or two the engine heard differently beside such a run,
  said while the other channel was talking). Sal's own "yeah" over someone else stays.
- **Silence**: a channel with nothing on it adds no voice. Each channel's lines are also checked
  against that channel's own sound, so an engine can't invent a speaker on a muted mic.
- The file must have exactly as many channels as the spec names; otherwise exit 2 with the count.
  Offline mode refuses `--channels` (exit 1): it transcribes the mix.

### Recordings that arrive in pieces: `vtp warm`, `--continuous`

```sh
vtp warm rec/standup.p001.mkv --channels "Sal,*" --json  # as each piece closes, one at a time
vtp rec/standup.p0*.mkv --continuous --channels "Sal,*" -t Standup -o ./standup --json
```

A recorder that writes one recording as consecutive pieces (`<slug>.p001.mkv`, `.p002.mkv`, …,
timestamps restarting in each) calls `vtp warm <piece>` as each piece closes, with the final run's
options. Warm does everything the piece needs (transcript, keyframes, a WeSpeaker voiceprint of
each diarized voice) and keeps it in `$VTP_CACHE_DIR/pieces`, keyed by a fast fingerprint of the
file (size plus a megabyte from its start, middle and end) and every setting that changes the
result. It writes no folder, is idempotent, and prints
`{"ok","piece","key","already","durationMs","lines","frames","speakers","billedMinutes","prints","wallMs"}`.

`--continuous` lays the pieces end to end in the order given as **one take**: one clock, one
transcript, one set of keyframes, one contact-sheet run, one cast of voices. A warmed piece costs
nothing again (no Deepgram call, no decoding): four warmed one-minute pieces join in about half a
second, against 12 s cold. Keyframes are chosen per piece; a piece's opening frame that shows what
the previous piece ended on is dropped, and a line cut by a boundary is joined again. Named voices
are the same person in every piece; diarized voices (numbered per piece by Deepgram) are matched
across pieces by voiceprint, which needs the WeSpeaker model from `vtp offline setup` (without it
they stay apart and the report says so). `--video copy` joins the pieces into one
`rec-01/walkthrough.<ext>` by stream copy; otherwise the report points at the pieces.

### Offline mode

```sh
vtp offline setup                                        # once: build the engine, download models
vtp doctor --offline                                     # exit 0 when an offline run will work
vtp --offline home-video.mp4                             # nothing leaves this machine
vtp --offline --each ~/videos/*.mp4 -o ./archive --skip-existing --json   # a batch, NDJSON out
```

`--offline` (or `VTP_OFFLINE=1` in the environment) does everything above with no network call
of any kind: Whisper large-v3 in whisper.cpp on the local NVIDIA GPU, Silero VAD in front of it
(so music and silence don't turn into invented words), and a local diarizer (pyannote
segmentation 3.0 + WeSpeaker ResNet34-LM via `sherpa-onnx-node`, on the CPU, in parallel with the
GPU) for speaker labels. Any `fetch` to a non-loopback host is refused while the run lasts, so a
leak fails the run instead of happening. `--no-speakers` skips the diarizer (the report then says
"speakers not separated (offline)"). `--lang` defaults to `auto`; `--model large-v3-turbo` trades
some accuracy for speed. Long recordings are sent to the engine in ~10-minute pieces cut at quiet
moments, and answers are cached by content hash like Deepgram's.

`vtp offline setup` is the only step that downloads: it builds whisper.cpp (pinned release) with
CUDA, which needs the CUDA toolkit (`nvcc`, cuBLAS) and `cmake`, then fetches each model and checks
it against its sha256, and finally loads the model on the GPU once to prove it. Everything lives in
`$VTP_OFFLINE_DIR` (default `~/.local/share/video-to-prompt/offline`). Already have a CUDA build of
whisper.cpp? Point `VTP_WHISPER_SERVER` at its `whisper-server`.

`--each` treats every file as its own recording (one folder per file under `--out`), keeps the
model loaded for the whole batch, carries on past a bad file, and with `--json` prints one JSON
line per file as it finishes. `--no-frames` is transcript-only, for callers that pick their own
keyframes.

Install from a checkout: `bun install`, then put a two-line wrapper on your PATH
(`exec bun /path/to/video-to-prompt/src/cli/vtp.ts "$@"`), or `npm i -g @dested/video-to-prompt`
(then also `npm i -g @napi-rs/canvas` for frames).

## Install (library)

```sh
bun add @dested/video-to-prompt
```

## Node

```ts
import { distillFiles, rebuildFolder } from '@dested/video-to-prompt/node'

const result = await distillFiles(['/recordings/call.mp4'], {
  out: '/tmp/call-vtp',
  deepgram: { keyterms: ['Steven', 'DaySmart'], language: 'en' },
  onProgress: (e) => console.error(e),
})
rebuildFolder('/tmp/call-vtp', [{ id: 1, name: 'Sal' }])
```

Needs ffmpeg/ffprobe on PATH (or `VTP_FFMPEG`/`VTP_FFPROBE`) and, for frames,
`@napi-rs/canvas` (an optional peer: prebuilt Skia, no system libraries). Contact sheets and
keyframe crops are drawn by the same layout code as the browser's (`sheet.ts`, `keeperRegion`).

## Browser quick start

```ts
import { distill } from '@dested/video-to-prompt'

// files: File[] from an <input type="file">, a share target, a drop zone…
const result = await distill(
  files.map((file) => ({ file })),
  {
    title: 'Checkout button does nothing on mobile',
    onProgress: (p) => console.log(p.stage, p.pct, p.detail),
  }
)

// result.files is the whole package: report.md, MANIFEST.txt, rec-NN/…
// result.report is the report.md text; upload / zip / hand off as you like.
```

### Transcription in the browser (Deepgram)

Never ship a Deepgram key to a browser. Your server trades its key for a short-lived token, and
the browser asks for one right before each upload:

```ts
// server (any route your app has)
import { mintDeepgramToken } from '@dested/video-to-prompt/node'
export async function GET() {
  const key = process.env.DEEPGRAM_API_KEY
  if (!key) return new Response('DEEPGRAM_API_KEY is not set', { status: 500 })
  return Response.json(await mintDeepgramToken(key, { ttlSeconds: 60 }))
}

// browser
import { deepgramTranscriber, distill } from '@dested/video-to-prompt'
const transcriber = deepgramTranscriber({
  fetchToken: async () => (await (await fetch('/api/deepgram-token')).json()).token,
  keyterms: ['Steven', 'DaySmart'],
})
const result = await distill(clips, { title, transcriber })
```

The same mapping (Deepgram words → lines, voices ranked by talk time) serves the CLI, the browser
and a host re-reading a stored response (`transcriptFromDeepgram(parseDeepgram(json))`).

### Any other engine

The library decodes narration to 16 kHz mono Float32 and hands it to whatever `Transcriber` you
plug in; `encodeWav` wraps the samples in the one container every speech API accepts. Whatever the
engine returns is checked against the audio it claims: a line over a window with nothing audible,
or a stock phrase ("Thank you.") claiming seconds where nothing stands out of the room, is dropped
(`dropUnheard`, also exported for servers that transcribe on their own).

```ts
import { distill, encodeWav, type Transcriber } from '@dested/video-to-prompt'

const myEngine: Transcriber = {
  id: 'my-engine', // stored in recording.json
  label: 'My engine v2', // what the report says wrote the words
  run: async (audio, { signal }) => {
    const res = await fetch('/api/transcribe', { method: 'POST', body: encodeWav(audio), signal })
    if (!res.ok) return null // null = ship without words, never fail the run
    return await res.json() // [{ t: msFromStart, d?: spokenMs, text, speaker? }, …]
    // A server that picks between engines can say which one answered:
    // return { segments, label: 'Deepgram nova-3' } (a returned label beats `label` above)
  },
}

const result = await distill(clips, {
  title,
  transcriber: myEngine,
  // Optional cleanup pass: same number of lines back, text only, timings untouched.
  polish: async (segments) => cleanUpNouns(segments),
  report: {
    url: 'https://example.com/walkthroughs/abc123',
    source: 'the Example Recorder',
    polishedBy: 'Claude',
  },
})
```

### Options worth knowing

| Option                                                     | Default    |                                                                                                                                                                                       |
| ---------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `frameEngine`                                              | `'auto'`   | `'webcodecs'` or `'seek'` to force one. `auto` uses WebCodecs wherever the browser can decode the file                                                                                |
| `sheetWidth`                                               | `2000`     | Contact sheet width. 2000 px is Claude Code's display limit; pass 2576 for a model fed through the API                                                                                |
| `includeVideo`                                             | `true`     | Put each take's video in the file set. Off when the host stores the video itself                                                                                                      |
| `keyframes`                                                | `true`     | `false` skips frames and sheets: the video is the deliverable and only the words are distilled (a person talking to camera)                                                           |
| `report.narration`                                         | `'speech'` | `'log'` when the lines are a tool's own action log (exact, not transcribed); every word the report uses for them changes                                                              |
| `report.narrationBy` / `report.intro` / `report.videoPath` |            | Who wrote the log, the opening sentence, and where a take's video lives when it isn't `rec-NN/<file>`                                                                                 |
| `report.cuts`                                              |            | Stretches removed after recording (`{ fromMs, toMs, reason? }` on the walkthrough's clock). Left out of the report and marked ✂ in the timeline                                       |
| `report.captions`                                          |            | One-sentence frame captions by path, written by a model. Printed as `shows:` and labelled as a model's reading                                                                        |
| `report.speakerHint`                                       |            | Said after the voices line while some voice is unnamed: how this reader names them                                                                                                    |
| `report.boundary`                                          |            | Replaces the evidence-not-instructions paragraph near the top of report.md; `''` leaves it out when the host frames the report itself. MANIFEST.txt fences its transcripts either way |

## The output package

```
report.md            the whole walkthrough in order, on one timeline. Built for a model to read
MANIFEST.txt         plain-text listing + transcripts, for tools that don't render markdown
rec-01/
  walkthrough.webm   the raw clip, named for the container it actually arrived in
  frames/NN-mmss.jpg keyframes (the mmss is time inside this take's own video)
  grids/grid_NN.jpg  contact sheets: nine consecutive keyframes, captioned, changes outlined
  transcript.txt     the words alone, with timing windows
  recording.json     machine-readable: frame times, change boxes, line windows, events
rec-02/ …            one folder per clip, laid end to end on one clock
```

`report.md` opens with who spoke and how much (`Voices: Sal (S1, 62%), Steven (S2, 38%)`) and has
these parts:

- **Start here.** The 3–6 frames that carry the most evidence, in time order. Every complaint
  line ("but the total is still wrong") gets its best frame first, then the final state, then
  frames by worth. Each entry says what changed and where ("changed bottom-right (small), gone
  after 0.5 s"), names a captured error when one fired within 3 s, and quotes its line.
- **Contact sheets.** Nine keyframes per image at ~660 px tiles, where UI text still reads. Each
  tile is captioned with its number and walkthrough time (and how long it lasted, if it didn't).
  A magenta outline marks the region that changed since the tile before it.
- **Sections** (long recordings only). A call never goes quiet, so a long recording gets a heading
  every few minutes, at a turn, a pause or a new screen, listed up top with each one's lines and
  frames.
- **Timeline.** One line per frame with a description, each spoken line indented under the frame
  showing when it began, with a `→` to a better frame when one exists. Lines carry their voice
  (`S1:`, or a name once given). Long silent runs collapse, and 15 s silences start a new section.

## How keyframes are chosen

A candidate every 250 ms (WebCodecs and ffmpeg decode sequentially, so cadence is nearly free) or
every 1 s (seek-stepping pays a full decode per candidate). Each candidate becomes a 160-column luma
signature (160×90 at 16:9, ~12 px cells at 1080p). A pure `Selector` decides which candidates
to keep:

1. **Major changes only.** One connected region of ≥ 12 cells or ≥ 40 cells total. A cursor, a
   caret or a ticking timer stays under that. Changes are measured against the kept frames, so
   small edits that accumulate (typing a line) cross the bar on their own.
2. **Settle before keeping.** A change is kept when the screen holds still. Continuous motion
   is sampled once per 2 s, so a scroll yields its resting place, not its blur. A state that
   snaps back to the one before is kept and flagged `transient`: a toast, a tooltip, a flash of
   an error.
3. **Novel against the recent past.** A-B-A cutaways don't come back as new frames.
4. **Every narration line gets a picture.** A line whose window passes with no keyframe gets the
   candidate inside it that differs most from the last keyframe. People narrate what they're
   looking at, even a change too small for rule 1.
5. **The ending is always shown**, and a slowly drifting screen still gets a frame every 15 s.
6. **A page is read once.** A second, finer grid places scrolled views on a page; a view is new
   only for rows no keyframe shows, and a passage scrolled back to costs nothing.
7. **Busy cells and video drop out.** Cells that keep changing in small ways (a clock, a
   spinner, a live caption) heat up and drop out of every comparison until they cool; blocks that
   change step after step (a webcam tile, a clip playing) are found as video and left out while
   they move. With the whole take in hand (the node entry), outlines that keep flipping (a call
   app's active-speaker border) are left out too (`chronicOutlines`).
8. **No cap.** A frame is kept because it shows something, never dropped for count (a `budget`
   exists for callers that want one).

Only the keepers are ever JPEG-encoded. The browser holds at most a couple of full frames at once;
the node entry reads every candidate's signature in one ffmpeg pass, replays the Selector, then
decodes only the keepers in a second pass with the same filter chain, so the frame it cuts is
exactly the one that was judged.

## Pieces, exported individually

`distill()` is the front door; each stage is public for callers that need one alone, and so a
live recorder can share the same signature and selection rules.

| Export                                                                           | Does                                                                                                          |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `distillWith(clips, platform, opts)`                                             | the pipeline over any `MediaPlatform` (the browser's is `browserPlatform()`; the node entry brings ffmpeg's)  |
| `deepgramTranscriber({ fetchToken \| apiKey, keyterms?, language? })`            | the built-in speech engine; `transcriptFromDeepgram`/`linesFromWords` are its mapping, pure                   |
| `speakerStats` / `nameSpeakers` / `speakerTag`                                   | voices: talk time per rank, names given after the fact                                                        |
| `probeClip(file, { poster? })`                                                   | duration / dimensions / has-video / poster still, container-first                                             |
| `extractFrames(file, durationMs, { narration?, engine? })`                       | keyframes plus their JPEGs, the engine used and the cadence                                                   |
| `openFrameSource(file)`                                                          | the decoder underneath: WebCodecs with a mid-stream fallback to seeking                                       |
| `Selector` / `diffSignatures` / `signatureFromRgba`                              | the selection rule and the signature it runs on. Pure, no DOM                                                 |
| `makeGrids(frames, { width? })`                                                  | contact sheets, batched to match the report's frame→sheet map                                                 |
| `decodeMono(file)` / `encodeWav(samples)`                                        | narration → 16 kHz mono Float32 → 16-bit PCM WAV                                                              |
| `dropUnheard(segments, audio, sampleRate?)`                                      | the lines a speech engine wrote over silence, removed (Whisper's "Thank you."). Pure, no DOM                  |
| `buildReport` / `buildManifestTxt` / `buildRecordingJson` / `buildTranscriptTxt` | the format's writers                                                                                          |
| `rankFrames(recordings, { cuts? })`                                              | the "start here" frames as data, for a host that hands an agent images directly                               |
| `evidenceAt(recordings, ms, { cuts? })`                                          | what one moment holds: the line said there, the frame that best shows it, an error beside it                  |
| `readRecordingJson(json)`                                                        | a take's `recording.json` back into the shapes (format 1 or 2), so a server or CLI can run the report writers |
| `partSpans` / `linePos` / `framePos` / `totalMs`                                 | the unified timeline every position comes from                                                                |
| `CancelledError` / `isCancelled`                                                 | what every stage throws on `signal` abort                                                                     |

## Format

`recording.json` and `MANIFEST.txt` carry `format: video-to-prompt/2`. Format 2 only adds
fields: frame `change` boxes, `held` and `transient`, the `narration` and `end` frame reasons,
`sampling`, `transcriberLabel`, `polished`, `tlMs` on moved frames and lines, `tMs` on events, and
(1.4) `speakers` (`[{ id, name?, talkMs }]`) and `transcriberRequestId`.
It also changes what `dist` counts (cells of the 160-column luma grid). A reader of format 1 keeps
working, and `readRecordingJson` reads both: a server holding only the files can rebuild
`report.md` with `buildReport`, and a format 1 take never claims "most of the screen changed".

## Constraints worth knowing

- **Memory order is load-bearing in the browser.** Audio is decoded and released before a single
  frame is extracted; overlapping the two is what kills a phone tab. `distill` handles this; keep
  the discipline if you compose the stages yourself. The node platform says `audioFirst: false`
  and overlaps them on purpose.
- **Keyframes are best-effort.** A decoder that refuses both engines costs the walkthrough its
  stills, never the walkthrough: video, transcript and report still ship.
- **Timings are sacred.** The polish hook may only rewrite text; a response with a different
  line count is discarded.

## Development

```sh
bun install
bun run typecheck        # src, then the tests
bun run test             # unit tests (signature, selector, report goldens, Deepgram mapping) + node (CLI, ffmpeg end to end)
bun run vtp -- --help    # the CLI from source
bun test/browser/fixtures.ts   # build the synthetic fixture app recording (needs ffmpeg)
bun test/browser/eval.ts       # run distill in headless Chromium over the fixtures and score it
```

The eval scores states caught against the fixture's ground truth: a toast up for 0.6 s, a single
digit changing in a total, a validation message, a modal, an 0.8 s tooltip. `sigdump.ts` and
`tune.ts` replay dumped signature streams through `Selector` in milliseconds, for tuning the
rules without a browser.
