import { describe, expect, test } from 'bun:test'
import { readRecordingJson } from '../../src/read.ts'
import {
  buildManifestTxt,
  buildRecordingJson,
  buildReport,
  buildTranscriptTxt,
} from '../../src/report.ts'
import { nameSpeakers, rankByTalk, speakerStats, speakerTag } from '../../src/speakers.ts'
import type { Recording, RecordingFrame, Session, TranscriptSegment } from '../../src/types.ts'

process.env.TZ = 'UTC'
const T0 = Date.UTC(2026, 10, 20, 19, 6, 0)

const session: Session = {
  id: 's',
  name: 'Steven call',
  slug: 'steven-call',
  createdAt: T0,
  updatedAt: T0,
  origin: '',
  recCount: 1,
}

/** A call: two voices taking turns every 20 s, `minutes` long, a new screen every 3 minutes. */
function call(minutes: number, speakers?: Recording['meta']['speakers']): Recording {
  const transcript: TranscriptSegment[] = []
  for (let t = 0, i = 0; t < minutes * 60000; t += 10000, i++) {
    transcript.push({
      t,
      d: 8000,
      text: `Line ${i} about the calendar.`,
      speaker: Math.floor(t / 20000) % 2 ? 2 : 1,
    })
  }
  const frames: RecordingFrame[] = []
  for (let t = 0, i = 1; t < minutes * 60000; t += 180000, i++) {
    frames.push({
      index: i,
      t,
      file: `frames/${String(i).padStart(2, '0')}-${Math.floor(t / 60000)}00.jpg`,
      reason: i === 1 ? 'start' : 'change',
      ...(i === 1 ? {} : { dist: 9000 }),
    })
  }
  return {
    id: 'r1',
    sessionId: 's',
    index: 1,
    createdAt: T0,
    state: 'done',
    mime: 'video/mp4',
    chunks: 0,
    meta: {
      startedAt: T0,
      durationMs: minutes * 60000,
      sampled: minutes * 240,
      sampling: { engine: 'ffmpeg', stepMs: 250 },
      frames,
      transcript,
      transcriber: 'deepgram',
      transcriberLabel: 'Deepgram nova-3, voices told apart by its diarizer',
      transcriberRequestId: 'req-9',
      ...(speakers ? { speakers } : {}),
      events: [],
      videoFile: 'walkthrough.mp4',
    },
  }
}

describe('speakers', () => {
  test('talk time per voice, names carried over', () => {
    const stats = speakerStats(
      [
        { t: 0, d: 3000, text: 'a', speaker: 1 },
        { t: 3000, d: 1000, text: 'b', speaker: 2 },
        { t: 4000, d: 2000, text: 'c', speaker: 1 },
        { t: 6000, text: 'no length here', speaker: 2 },
      ],
      [{ id: 2, name: 'Steven' }]
    )
    expect(stats).toEqual([
      { id: 1, talkMs: 5000 },
      { id: 2, name: 'Steven', talkMs: 1000 + 3 * 380 },
    ])
  })

  test('raw diarizer ids rank by talk time, ties by who spoke first', () => {
    const rank = rankByTalk(
      new Map([
        [0, 10],
        [1, 30],
        [2, 10],
      ]),
      new Map([
        [0, 5],
        [1, 0],
        [2, 1],
      ])
    )
    expect([...rank.entries()]).toEqual([
      [1, 1],
      [2, 2],
      [0, 3],
    ])
  })

  test('naming: set, clear, refuse a voice nobody heard', () => {
    const named = nameSpeakers(
      [
        { id: 1, talkMs: 5 },
        { id: 2, name: 'Old', talkMs: 3 },
      ],
      { 1: 'Sal', 2: '', 7: 'Ghost' }
    )
    expect(named.speakers).toEqual([
      { id: 1, name: 'Sal', talkMs: 5 },
      { id: 2, talkMs: 3 },
    ])
    expect(named.unknown).toEqual([7])
    expect(speakerTag(1, named.speakers)).toBe('Sal')
    expect(speakerTag(2, named.speakers)).toBe('S2')
  })
})

describe('report voices', () => {
  test('named voices label every line, with shares up top', () => {
    const rec = call(2, [
      { id: 1, name: 'Sal', talkMs: 64000 },
      { id: 2, name: 'Steven', talkMs: 56000 },
    ])
    const report = buildReport(session, [rec], { speakerHint: 'HINT' })
    expect(report).toContain('Voices, by how much each spoke: Sal (S1, 53%), Steven (S2, 47%).')
    expect(report).toContain('Names were given after the recording')
    expect(report).not.toContain('HINT')
    expect(report).toContain('Sal: Line 0 about the calendar.')
    expect(report).toContain('Steven: Line 2 about the calendar.')
    expect(buildTranscriptTxt(rec.meta)).toContain('] Steven: Line 2')
    expect(buildManifestTxt(session, [rec])).toContain('] Sal: Line 0')
  })

  test('unnamed voices are numbered, and the hint says how to name them', () => {
    const rec = call(2, [
      { id: 1, talkMs: 64000 },
      { id: 2, talkMs: 56000 },
    ])
    const report = buildReport(session, [rec], { speakerHint: 'Name them with vtp name.' })
    expect(report).toContain('Voices, by how much each spoke: S1 (53%), S2 (47%).')
    expect(report).toContain('Name them with vtp name.')
    expect(report).toContain('S2: Line 2 about the calendar.')
  })

  test('voices, names and the request id survive recording.json', () => {
    const rec = call(2, [
      { id: 1, name: 'Sal', talkMs: 64000 },
      { id: 2, talkMs: 56000 },
    ])
    const read = readRecordingJson(buildRecordingJson(session, rec))
    expect(read?.recording.meta.speakers).toEqual(rec.meta.speakers)
    expect(read?.recording.meta.transcriberRequestId).toBe('req-9')
    expect(buildReport(session, read ? [read.recording] : [])).toBe(buildReport(session, [rec]))
  })
})

describe('report sections', () => {
  test('a long call gets a heading every few minutes and a list of them up top', () => {
    const report = buildReport(session, [
      call(20, [
        { id: 1, talkMs: 1 },
        { id: 2, talkMs: 1 },
      ]),
    ])
    const headings = report.split('\n').filter((l) => l.startsWith('### '))
    expect(headings.length).toBeGreaterThanOrEqual(3)
    expect(headings.length).toBeLessThanOrEqual(6)
    expect(report).toContain('## Sections')
    // Every section opens on a turn or a new screen, and says who opened it.
    for (const h of headings) expect(h).toMatch(/^### \d+:\d\d · S[12]: "Line \d+/)
    const listed = report.split('## Sections')[1]?.split('\n\n')[1]?.split('\n') ?? []
    expect(listed.length).toBe(headings.length + 1)
    expect(listed[0]).toMatch(
      /^- \*\*0:00–\d+:\d\d\*\* S1: "Line 0 about the calendar\." · \d+ lines, \d+ frames?$/
    )
  })

  test('a short take has none', () => {
    const report = buildReport(session, [call(3)])
    expect(report).not.toContain('## Sections')
    expect(report).not.toContain('### ')
  })
})
