import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { main } from '../../src/cli/vtp.ts'
import { transcriptKey } from '../../src/node/cache.ts'
import {
  distillFiles,
  parseSpeakerNames,
  rebuildFolder,
  vtpReportOptions,
} from '../../src/node/distill.ts'
import { parseDotenv } from '../../src/node/env.ts'
import { UsageError } from '../../src/node/errors.ts'
import { timeInName } from '../../src/node/platform.ts'
import { buildRecordingJson, buildReport } from '../../src/report.ts'
import type { Recording, Session } from '../../src/types.ts'

process.env.TZ = 'UTC'
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0

const session: Session = {
  id: 's',
  name: 'Call',
  slug: 'call',
  createdAt: 0,
  updatedAt: 0,
  origin: '',
  recCount: 1,
}

function take(): Recording {
  return {
    id: 'r1',
    sessionId: 's',
    index: 1,
    createdAt: 0,
    state: 'done',
    mime: 'video/mp4',
    chunks: 0,
    meta: {
      startedAt: 0,
      durationMs: 30000,
      sampled: 120,
      frames: [],
      transcript: [
        { t: 0, d: 4000, text: 'Hi Steven.', speaker: 1 },
        { t: 5000, d: 3000, text: 'Hey Sal.', speaker: 2 },
      ],
      transcriber: 'deepgram',
      transcriberLabel: 'Deepgram nova-3',
      speakers: [
        { id: 1, talkMs: 4000 },
        { id: 2, talkMs: 3000 },
      ],
      events: [],
      videoFile: 'walkthrough.mp4',
    },
  }
}

describe('vtp helpers', () => {
  test('names: N=Name, rec-NN:N=Name, N:N=Name, a blank clears', () => {
    expect(parseSpeakerNames(['1=Sal', 'rec-02:2=Steven', '3:1=Tony B', '4='])).toEqual([
      { id: 1, name: 'Sal' },
      { part: 2, id: 2, name: 'Steven' },
      { part: 3, id: 1, name: 'Tony B' },
      { id: 4, name: '' },
    ])
    expect(() => parseSpeakerNames(['Sal'])).toThrow(UsageError)
  })

  test('a recorder name says when it began', () => {
    const at = timeInName('2026-11-20 12.06 Devlog.mp4')
    expect(at === undefined ? '' : new Date(at).toISOString()).toBe('2026-11-20T12:06:00.000Z')
    expect(timeInName('Screen Recording 2026-11-20 at 09.15.42.mov')).toBe(
      Date.UTC(2026, 10, 20, 9, 15, 42)
    )
    expect(timeInName('clip.mp4')).toBeUndefined()
    expect(timeInName('2026-19-40 99.99.mp4')).toBeUndefined()
  })

  test('.env lines: quotes, export, comments', () => {
    expect(parseDotenv('# k\nexport A=1\nB="two words"\nC=three # note\n\nbad line')).toEqual({
      A: '1',
      B: 'two words',
      C: 'three',
    })
  })

  test('the cache key changes with the request, not with the run', () => {
    expect(transcriptKey('h', 'model=nova-3')).toBe(transcriptKey('h', 'model=nova-3'))
    expect(transcriptKey('h', 'model=nova-3')).not.toBe(
      transcriptKey('h', 'model=nova-3&keyterm=x')
    )
  })

  test('the intro fits what was found', () => {
    expect(vtpReportOptions([take()]).intro).toContain('conversation: 2 voices')
    const memo = take()
    memo.meta.speakers = [{ id: 1, talkMs: 1 }]
    memo.meta.sampled = 0
    expect(vtpReportOptions([memo]).intro).toBe('An audio recording: one voice, transcribed.')
  })
})

describe('vtp name / report', () => {
  test('naming voices rewrites the folder without transcribing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vtp-name-'))
    try {
      const rec = take()
      const opts = vtpReportOptions([rec])
      writeFileSync(join(dir, 'report.md'), buildReport(session, [rec], opts))
      writeFileSync(join(dir, 'MANIFEST.txt'), 'x')
      const recDir = join(dir, 'rec-01')
      mkdirSync(recDir)
      writeFileSync(join(recDir, 'recording.json'), buildRecordingJson(session, rec))
      const out = rebuildFolder(dir, parseSpeakerNames(['1=Sal', '2=Steven']))
      expect(out.takes[0]?.speakers.map((s) => s.name)).toEqual(['Sal', 'Steven'])
      const report = readFileSync(join(dir, 'report.md'), 'utf8')
      expect(report).toContain('Sal: Hi Steven.')
      expect(report).toContain('Voices, by how much each spoke: Sal (S1, 57%), Steven (S2, 43%).')
      expect(readFileSync(join(recDir, 'transcript.txt'), 'utf8')).toContain('Steven: Hey Sal.')
      expect(
        JSON.parse(readFileSync(join(recDir, 'recording.json'), 'utf8')).recording.speakers[0].name
      ).toBe('Sal')
      expect(() => rebuildFolder(dir, parseSpeakerNames(['5=Ghost']))).toThrow(/no such voice: S5/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('vtp CLI', () => {
  test('bad usage exits 2 with a hint; --help exits 0', async () => {
    const out: string[] = []
    const write = process.stdout.write.bind(process.stdout)
    const err = process.stderr.write.bind(process.stderr)
    process.stdout.write = (chunk: string | Uint8Array) => (out.push(String(chunk)), true)
    process.stderr.write = () => true
    try {
      expect(await main(['--help'])).toBe(0)
      expect(out.join('')).toContain('vtp name <folder> N=Name')
      out.length = 0
      expect(await main(['/nope/missing.mp4', '--no-transcribe', '--json'])).toBe(2)
      const result = JSON.parse(out.join(''))
      expect(result).toMatchObject({ ok: false, exitCode: 2 })
      expect(result.error).toContain('no such file')
      out.length = 0
      expect(await main(['x.mp4', '--crop', '0,0,2,1', '--json'])).toBe(2)
      expect(await main(['x.mp4', '--no-frames', '--no-transcribe'])).toBe(2)
      expect(await main(['name'])).toBe(2)
    } finally {
      process.stdout.write = write
      process.stderr.write = err
    }
  })
})

describe.skipIf(!hasFfmpeg)('distillFiles (ffmpeg)', () => {
  test('a screen recording with a change becomes the format 2 folder, video linked in', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vtp-e2e-'))
    try {
      const src = join(dir, 'clip.mp4')
      // 4 s white, then a dark box appears and stays: two states.
      const made = spawnSync('ffmpeg', [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=c=white:s=640x360:r=30:d=8',
        '-vf',
        "drawbox=x=100:y=100:w=200:h=80:color=black:t=fill:enable='gte(t,4)'",
        '-pix_fmt',
        'yuv420p',
        '-y',
        src,
      ])
      expect(made.status).toBe(0)
      const out = join(dir, 'out')
      const result = await distillFiles([src], { out, transcribe: false })
      expect(result.ok).toBe(true)
      expect(result.frames).toBe(2)
      expect(result.durationMs).toBe(8000)
      for (const path of [
        'report.md',
        'MANIFEST.txt',
        'rec-01/recording.json',
        'rec-01/transcript.txt',
        'rec-01/grids/grid_01.jpg',
      ]) {
        expect(existsSync(join(out, path))).toBe(true)
      }
      expect(lstatSync(join(out, 'rec-01', 'walkthrough.mp4')).isSymbolicLink()).toBe(true)
      const json = JSON.parse(readFileSync(join(out, 'rec-01', 'recording.json'), 'utf8'))
      expect(json.recording.sampling).toEqual({ engine: 'ffmpeg', stepMs: 250 })
      expect(json.recording.frames.map((f: { reason: string }) => f.reason)).toEqual([
        'start',
        'change',
      ])
      const second = json.recording.frames[1]
      expect(second.tMs).toBeGreaterThanOrEqual(4000)
      expect(second.tMs).toBeLessThanOrEqual(4750)
      expect(readFileSync(join(out, 'report.md'), 'utf8')).toContain(
        'A screen recording with no speech in it.'
      )
      // A second run replaces its own folder; a stranger's folder is refused.
      await distillFiles([src], { out, transcribe: false, video: 'none' })
      expect(existsSync(join(out, 'rec-01', 'walkthrough.mp4'))).toBe(false)
      writeFileSync(join(dir, 'other.txt'), 'mine')
      await expect(distillFiles([src], { out: dir, transcribe: false })).rejects.toThrow(
        /isn't empty/
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60000)
})
