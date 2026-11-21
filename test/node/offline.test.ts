import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import {
  closeSync,
  existsSync,
  ftruncateSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { main } from '../../src/cli/vtp.ts'
import { distillFiles, type FileTranscriber } from '../../src/node/distill.ts'
import { OfflineViolationError } from '../../src/node/errors.ts'
import { offlinePaths, VAD_MODEL, WHISPER_MODELS } from '../../src/node/offline/catalog.ts'
import { diarize } from '../../src/node/offline/diarize.ts'
import { decodeAudioFile } from '../../src/node/ffmpeg.ts'

/**
 * Offline mode end to end, with a stand-in engine (test/node/fake-whisper-server.ts)
 * and sparse files the size of the real models: the CLI, the batch, the
 * cache, the report's wording and the network guard, without a GPU.
 */

process.env.TZ = 'UTC'
const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0
const FAKE = join(import.meta.dir, 'fake-whisper-server.ts')

/** A file of `bytes` that takes no disk: the size checks pass, nothing reads it. */
function sparse(path: string, bytes: number): void {
  mkdirSync(join(path, '..'), { recursive: true })
  const fd = openSync(path, 'w')
  ftruncateSync(fd, bytes)
  closeSync(fd)
}

function clip(path: string, seconds: number): void {
  const made = spawnSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    `color=c=white:s=320x180:r=15:d=${seconds}`,
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=220:duration=${seconds}`,
    '-vf',
    "drawbox=x=40:y=40:w=100:h=60:color=black:t=fill:enable='gte(t,3)'",
    '-pix_fmt',
    'yuv420p',
    '-shortest',
    '-y',
    path,
  ])
  if (made.status !== 0) throw new Error(String(made.stderr))
}

describe.skipIf(!hasFfmpeg)('offline mode (fake engine)', () => {
  const saved = { ...process.env }
  let dir = ''
  let log = ''
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'vtp-offline-'))
    log = join(dir, 'engine.log')
    process.env.VTP_OFFLINE_DIR = join(dir, 'offline')
    process.env.VTP_CACHE_DIR = join(dir, 'cache')
    process.env.VTP_WHISPER_SERVER = FAKE
    process.env.FAKE_WHISPER_LOG = log
    delete process.env.VTP_OUT_DIR
    const paths = offlinePaths()
    sparse(paths.whisper('large-v3'), WHISPER_MODELS['large-v3'].bytes)
    sparse(paths.vad, VAD_MODEL.bytes ?? 0)
    clip(join(dir, 'a.mp4'), 6)
    clip(join(dir, 'b.mp4'), 7)
  })
  afterAll(() => {
    process.env = saved
    rmSync(dir, { recursive: true, force: true })
  })

  test('a batch: one engine load, a folder per file, the report says voices were not separated', async () => {
    const out = join(dir, 'archive')
    const code = await main([
      '--offline',
      '--no-speakers',
      '--each',
      '-q',
      join(dir, 'a.mp4'),
      join(dir, 'b.mp4'),
      '-o',
      out,
      '--json',
    ])
    expect(code).toBe(0)
    const lines = readFileSync(log, 'utf8').trim().split('\n')
    expect(lines.filter((l) => l.startsWith('launch')).length).toBe(1)
    expect(lines.filter((l) => l.startsWith('inference auto')).length).toBe(2)
    for (const name of ['a', 'b']) {
      const report = readFileSync(join(out, name, 'report.md'), 'utf8')
      expect(report).toContain('speakers not separated (offline)')
      expect(report).toContain('Whisper large-v3 via whisper.cpp on this machine (offline)')
      const transcript = readFileSync(join(out, name, 'rec-01', 'transcript.txt'), 'utf8')
      expect(transcript).toContain('Hello there.')
      expect(transcript).toContain('General Kenobi.')
      expect(transcript).not.toContain('[Music]')
      expect(existsSync(join(out, name, 'rec-01', 'grids', 'grid_01.jpg'))).toBe(true)
    }
    const json = JSON.parse(readFileSync(join(out, 'a', 'rec-01', 'recording.json'), 'utf8'))
    expect(json.recording.transcriber).toBe('whisper.cpp')
    expect(json.recording.speakers).toBeUndefined()

    // Again with --skip-existing: nothing to do, the engine never starts.
    writeFileSync(log, '')
    expect(
      await main([
        '--offline',
        '--no-speakers',
        '--each',
        '--skip-existing',
        '-q',
        join(dir, 'a.mp4'),
        '-o',
        out,
        '--json',
      ])
    ).toBe(0)
    expect(readFileSync(log, 'utf8')).toBe('')
  }, 60000)

  test('a re-run comes from the cache; --no-frames is transcript-only', async () => {
    writeFileSync(log, '')
    const out = join(dir, 'single')
    const result = await distillFiles([join(dir, 'a.mp4')], {
      out,
      offline: { speakers: false },
      frames: false,
    })
    expect(result.offline).toBe(true)
    expect(result.fromCache).toBe(true)
    expect(result.frames).toBe(0)
    expect(result.lines).toBe(2)
    expect(result.takes[0]?.languages).toEqual(['english'])
    expect(result.takes[0]?.speakersSeparated).toBe(false)
    expect(readFileSync(log, 'utf8')).toBe('')
  }, 60000)

  test('nothing in an offline run reaches the network: a transcriber that tries fails the run', async () => {
    const leaky: FileTranscriber = {
      id: 'leaky',
      run: async () => {
        await fetch('https://api.deepgram.com/v1/listen', { method: 'POST' })
        return []
      },
    }
    await expect(
      distillFiles([join(dir, 'b.mp4')], {
        out: join(dir, 'leak'),
        offline: true,
        transcriber: leaky,
        frames: false,
      })
    ).rejects.toBeInstanceOf(OfflineViolationError)
  }, 60000)

  test('a missing piece fails before any file is read, with the command that fixes it', async () => {
    const paths = offlinePaths()
    // Diarizer models were never placed in this offline folder.
    expect(existsSync(paths.segmentation)).toBe(false)
    expect(await main(['--offline', '-q', join(dir, 'a.mp4'), '-o', join(dir, 'x')])).toBe(3)
    expect(await main(['--offline', '--model', 'nova-3', '-q', join(dir, 'a.mp4')])).toBe(2)
    expect(await main(['--no-speakers', '-q', join(dir, 'a.mp4')])).toBe(2)
    expect(await main(['--offline', '--share-audio', '-q', join(dir, 'a.mp4')])).toBe(2)
    expect(existsSync(join(dir, 'x'))).toBe(false)
  })
})

/** The real local diarizer, when `vtp offline setup` has put its models on this machine. */
const real = offlinePaths({ ...process.env, VTP_OFFLINE_DIR: '' })
const sherpaWav = process.env.VTP_TEST_TWO_SPEAKERS
describe.skipIf(!existsSync(real.segmentation) || !existsSync(real.embedding) || !sherpaWav)(
  'local diarizer (real models)',
  () => {
    test('two voices come out as two', async () => {
      const audio = await decodeAudioFile(sherpaWav ?? '', 120000)
      expect(audio).not.toBeNull()
      const turns = await diarize(audio ?? new Float32Array(0), {
        segmentation: real.segmentation,
        embedding: real.embedding,
      })
      expect(new Set(turns.map((t) => t.speaker)).size).toBe(2)
    }, 120000)
  }
)
