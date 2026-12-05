import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { main } from '../../src/cli/vtp.ts'
import { parseChannels } from '../../src/channels.ts'
import {
  distillContinuous,
  linkVoices,
  mergePieces,
  pieceStem,
  type MergeInput,
} from '../../src/node/continuous.ts'
import { warmPiece } from '../../src/node/pieces.ts'
import type { Recording, RecordingFrame, TranscriptSegment } from '../../src/types.ts'

process.env.TZ = 'UTC'
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0

function take(transcript: TranscriptSegment[], frames: RecordingFrame[] = []): Recording {
  return {
    id: 'r',
    sessionId: 's',
    index: 1,
    createdAt: 0,
    state: 'done',
    mime: 'video/x-matroska',
    chunks: 0,
    meta: {
      startedAt: 0,
      durationMs: 60000,
      sampled: 240,
      frames,
      transcript,
      events: [],
      videoFile: 'walkthrough.mkv',
    },
  }
}

const frame = (index: number, t: number, extra: Partial<RecordingFrame> = {}): RecordingFrame => ({
  index,
  t,
  file: `frames/${String(index).padStart(2, '0')}-x.jpg`,
  reason: index === 1 ? 'start' : 'change',
  ...extra,
})

/** A unit vector leaning toward axis `k`: the same `k` is the same voice. */
const print = (k: number, wobble = 0): number[] =>
  Array.from({ length: 8 }, (_, i) => (i === k ? 1 : 0) + (i === (k + 1) % 8 ? wobble : 0))

describe('joining pieces', () => {
  test('one clock: lines and frames move by the pieces before them; frames renumber', () => {
    const a: MergeInput = {
      durationMs: 60000,
      take: take(
        [{ t: 1000, d: 2000, text: 'Hi all.', speaker: 1 }],
        [frame(1, 0), frame(2, 30000, { seen: [[40000, 50000]] })]
      ),
      voices: [{ id: 1, name: 'Sal', channel: 0, talkMs: 2000 }],
    }
    const b: MergeInput = {
      durationMs: 45000,
      take: take(
        [{ t: 10000, d: 2000, text: 'Next.', speaker: 1 }],
        [
          frame(1, 0),
          frame(2, 20000),
          frame(3, 21000, { detail: { of: 2, box: { x: 0, y: 0, w: 0.5, h: 0.5 } } }),
        ]
      ),
      voices: [{ id: 1, name: 'Sal', channel: 0, talkMs: 2000 }],
    }
    const m = mergePieces([a, b])
    expect(m.offsets).toEqual([0, 60000])
    expect(m.durationMs).toBe(105000)
    expect(m.transcript.map((l) => [l.t, l.speaker, l.text])).toEqual([
      [1000, 1, 'Hi all.'],
      [70000, 1, 'Next.'],
    ])
    expect(m.frames.map((f) => [f.index, f.t, f.file])).toEqual([
      [1, 0, 'frames/01-0000.jpg'],
      [2, 30000, 'frames/02-0030.jpg'],
      [3, 60000, 'frames/03-0100.jpg'],
      [4, 80000, 'frames/04-0120.jpg'],
      [5, 81000, 'frames/05-0121.jpg'],
    ])
    expect(m.frames[1]?.seen).toEqual([[40000, 50000]])
    expect(m.frames[4]?.detail?.of).toBe(4)
    expect(m.sources.get(4)).toEqual({ piece: 1, file: 'frames/02-x.jpg' })
    expect(m.linked.names.get(1)).toBe('Sal')

    // A piece that opens on what the last one ended on: its first frame goes.
    const deduped = mergePieces([a, b], [false, true])
    expect(deduped.frames.map((f) => f.t)).toEqual([0, 30000, 80000, 81000])
    expect(deduped.frames[3]?.detail?.of).toBe(3)
  })

  test('a line a boundary cut in two is one line again', () => {
    const a: MergeInput = {
      durationMs: 60000,
      take: take([{ t: 57000, d: 2800, text: 'The totals should include', speaker: 2 }]),
      voices: [{ id: 2, channel: 1, talkMs: 2800, print: print(0) }],
    }
    const b: MergeInput = {
      durationMs: 60000,
      take: take([
        { t: 200, d: 1500, text: 'the refunds.', speaker: 1 },
        { t: 5000, d: 1000, text: 'Agreed.', speaker: 2 },
      ]),
      voices: [
        { id: 1, channel: 1, talkMs: 1500, print: print(0, 0.1) },
        { id: 2, channel: 1, talkMs: 1000, print: print(3) },
      ],
    }
    const m = mergePieces([a, b])
    expect(m.transcript.map((l) => [l.t, l.d, l.speaker, l.text])).toEqual([
      [57000, 4700, 1, 'The totals should include the refunds.'],
      [65000, 1000, 2, 'Agreed.'],
    ])
  })

  test('voices: names join by name and come first; unnamed ones match by voiceprint, best pair first', () => {
    const linked = linkVoices([
      { piece: 0, id: 1, name: 'Sal', channel: 0, talkMs: 9000 },
      { piece: 0, id: 2, channel: 1, talkMs: 8000, print: print(0) },
      { piece: 0, id: 3, channel: 1, talkMs: 7000, print: print(4) },
      // Piece 1's diarizer numbered them the other way round, and a newcomer joined.
      { piece: 1, id: 1, name: 'Sal', channel: 0, talkMs: 5000 },
      { piece: 1, id: 2, channel: 1, talkMs: 9000, print: print(4, 0.2) },
      { piece: 1, id: 3, channel: 1, talkMs: 6000, print: print(0, 0.2) },
      { piece: 1, id: 4, channel: 1, talkMs: 5000, print: print(6) },
      // No print (too little speech, or no model): stands alone.
      { piece: 1, id: 5, channel: 1, talkMs: 300 },
    ])
    expect(linked.names).toEqual(new Map([[1, 'Sal']]))
    const id = (piece: number, v: number) => linked.ids.get(`${piece}:${v}`)
    expect([id(0, 1), id(1, 1)]).toEqual([1, 1])
    // print(4)'s voice talked 16 s in all, print(0)'s 14 s: ranked by talk after Sal.
    expect([id(0, 3), id(1, 2)]).toEqual([2, 2])
    expect([id(0, 2), id(1, 3)]).toEqual([3, 3])
    expect(id(1, 4)).toBe(4)
    expect(id(1, 5)).toBe(5)
    expect(linked.unprinted).toBe(1)
  })

  test('a piece name without its number', () => {
    expect(pieceStem('/rec/standup.p001.mkv')).toBe('standup')
    expect(pieceStem('call-p12.mka')).toBe('call')
    expect(pieceStem('plain.mp4')).toBe('plain')
  })

  test('CLI: --continuous with --each, warm with two files, a bad spec are usage errors; --channels offline exits 1', async () => {
    const out: string[] = []
    const write = process.stdout.write.bind(process.stdout)
    const err = process.stderr.write.bind(process.stderr)
    process.stdout.write = (chunk: string | Uint8Array) => (out.push(String(chunk)), true)
    process.stderr.write = () => true
    try {
      expect(await main(['a.mkv', 'b.mkv', '--continuous', '--each', '--json'])).toBe(2)
      expect(await main(['warm', 'a.mkv', 'b.mkv', '--json'])).toBe(2)
      expect(await main(['a.mkv', '--channels', 'Sal,,*', '--json'])).toBe(2)
      out.length = 0
      expect(await main(['a.mkv', '--channels', 'Sal,*', '--offline', '--json'])).toBe(1)
      expect(JSON.parse(out.join(''))).toMatchObject({ ok: false, exitCode: 1 })
      out.length = 0
      expect(await main(['warm', '--help'])).toBe(0)
      expect(out.join('')).toContain('"already"')
    } finally {
      process.stdout.write = write
      process.stderr.write = err
    }
  })
})

describe.skipIf(!hasFfmpeg)('warm, then --continuous (ffmpeg, fake Deepgram)', () => {
  let dir = ''
  const saved = { cache: process.env.VTP_CACHE_DIR }
  const realFetch = globalThis.fetch
  let calls = 0

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'vtp-pieces-'))
    process.env.VTP_CACHE_DIR = join(dir, 'cache')
    // Each piece: the mic (left) talks 0.5–2.5 s, the call (right) 3–5.5 s.
    const fake = async (input: string | URL | Request): Promise<Response> => {
      calls++
      const url = String(input instanceof Request ? input.url : input)
      expect(url).toContain('multichannel=true')
      const w = (start: number, text: string, speaker?: number) =>
        text.split(' ').map((word, i) => ({
          word: word.toLowerCase(),
          punctuated_word: word,
          start: start + i * 0.4,
          end: start + i * 0.4 + 0.35,
          ...(speaker === undefined ? {} : { speaker }),
        }))
      const body = {
        metadata: { request_id: `req-${calls}`, duration: 8 },
        results: {
          channels: [
            { alternatives: [{ words: w(0.5, 'Here is the next screen.') }] },
            { alternatives: [{ words: w(3, 'Looks good to me, ship it.', 0) }] },
          ],
        },
      }
      return new Response(JSON.stringify(body), { status: 200 })
    }
    globalThis.fetch = Object.assign(fake, { preconnect: realFetch.preconnect })
    const font = '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'
    for (const k of [1, 2]) {
      const tone = (f: number, a: number, b: number) =>
        `sine=frequency=${f}:sample_rate=48000:duration=8,volume=enable='between(t,${a},${b})':volume=1,volume=enable='not(between(t,${a},${b}))':volume=0`
      const made = spawnSync('ffmpeg', [
        '-v',
        'error',
        '-y',
        '-f',
        'lavfi',
        '-i',
        `color=c=white:s=640x360:r=30:d=8`,
        '-f',
        'lavfi',
        '-i',
        tone(220, 0.5, 2.5),
        '-f',
        'lavfi',
        '-i',
        tone(330, 3, 5.5),
        '-filter_complex',
        `[0:v]${existsSync(font) ? `drawtext=fontfile=${font}:text='Piece ${k}':x=40:y=40:fontsize=48,` : ''}drawbox=x=100:y=150:w=200:h=100:color=black:t=fill:enable='gte(t,4)'[v];[1:a][2:a]amerge=inputs=2[a]`,
        '-map',
        '[v]',
        '-map',
        '[a]',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'flac',
        join(dir, `demo.p00${k}.mkv`),
      ])
      if (made.status !== 0) throw new Error(made.stderr.toString())
    }
  })

  afterAll(() => {
    globalThis.fetch = realFetch
    if (saved.cache === undefined) delete process.env.VTP_CACHE_DIR
    else process.env.VTP_CACHE_DIR = saved.cache
    rmSync(dir, { recursive: true, force: true })
  })

  test('warmed pieces cost no Deepgram call; one take on one clock; Sal named', async () => {
    const channels = parseChannels('Sal,*')
    const deepgram = { apiKey: 'a-fake-key-the-fake-fetch-never-checks' }
    const pieces = [join(dir, 'demo.p001.mkv'), join(dir, 'demo.p002.mkv')]
    const first = await warmPiece(pieces[0] ?? '', { channels, deepgram })
    expect(first).toMatchObject({ ok: true, already: false, durationMs: 8000, speakers: 2 })
    expect(['made', 'unavailable']).toContain(first.prints)
    expect((await warmPiece(pieces[0] ?? '', { channels, deepgram })).already).toBe(true)
    await warmPiece(pieces[1] ?? '', { channels, deepgram })
    expect(calls).toBe(2)

    const out = join(dir, 'out')
    const result = await distillContinuous(pieces, { out, channels, deepgram })
    expect(calls).toBe(2)
    expect(result.pieces.map((p) => p.warm)).toEqual([true, true])
    expect(result.billedMinutes).toBe(0)
    expect(result.title).toBe('demo')
    expect(result.durationMs).toBe(16000)
    expect(result.takes).toHaveLength(1)
    const json = JSON.parse(readFileSync(join(out, 'rec-01', 'recording.json'), 'utf8'))
    const lines: { tMs: number; speaker: number; text: string }[] = json.recording.transcript
    expect(lines.map((l) => [Math.round(l.tMs / 100) * 100, l.speaker])).toEqual([
      [500, 1],
      [3000, 2],
      [8500, 1],
      [11000, 2],
    ])
    expect(json.recording.speakers[0]).toMatchObject({ id: 1, name: 'Sal' })
    // Frames: piece 1's two states, then piece 2 opens on a new one (the label changed).
    const times: number[] = json.recording.frames.map((f: { tMs: number }) => f.tMs)
    expect(times[0]).toBe(0)
    expect(times.some((t) => t >= 8000)).toBe(true)
    expect(existsSync(join(out, 'rec-01', 'grids', 'grid_01.jpg'))).toBe(true)
    const report = readFileSync(join(out, 'report.md'), 'utf8')
    expect(report).toContain('Sal: Here is the next screen.')
    expect(report).toContain('one recording in 2 pieces')

    // A cold piece (never warmed) is done in the final run and billed there.
    const cold = await distillContinuous(pieces, { out, channels, deepgram, cache: false })
    expect(calls).toBe(4)
    expect(cold.pieces.map((p) => p.warm)).toEqual([false, false])
  }, 120000)
})
