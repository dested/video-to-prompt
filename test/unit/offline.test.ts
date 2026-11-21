import { afterAll, describe, expect, test } from 'bun:test'
import { OfflineViolationError } from '../../src/node/errors.ts'
import { assignSpeakers } from '../../src/node/offline/diarize.ts'
import { enforceOffline, isLoopback, offlineChildEnv } from '../../src/node/offline/guard.ts'
import { maxGccFor } from '../../src/node/offline/setup.ts'
import {
  heardFromCached,
  promptFromTerms,
  whisperLanguage,
} from '../../src/node/offline/transcriber.ts'
import {
  chunkBounds,
  dropLoops,
  wordsFromWhisper,
  type WhisperResponse,
} from '../../src/node/offline/whisper.ts'

const res = (segments: WhisperResponse['segments'], language = 'english'): WhisperResponse => ({
  language,
  segments,
})

describe('wordsFromWhisper', () => {
  test('sub-word tokens join into words; punctuation sticks to the word before it', () => {
    const words = wordsFromWhisper(
      res([
        {
          text: ' Hello there, Kenobi.',
          start: 1,
          end: 3,
          words: [
            { word: ' Hel', start: 1, end: 1.2 },
            { word: 'lo', start: 1.2, end: 1.4 },
            { word: ' there', start: 1.5, end: 1.9 },
            { word: ',', start: 1.9, end: 1.95 },
            { word: ' Ken', start: 2, end: 2.3 },
            { word: 'obi', start: 2.3, end: 2.6 },
            { word: '.', start: 2.6, end: 2.7 },
          ],
        },
      ]),
      10
    )
    expect(words.map((w) => w.punctuated_word)).toEqual(['Hello', 'there,', 'Kenobi.'])
    expect(words[0]).toMatchObject({ start: 11, end: 11.4 })
    expect(words[2]).toMatchObject({ start: 12, end: 12.7 })
  })

  test('annotations, likely-nothing segments and special tokens never become words', () => {
    const words = wordsFromWhisper(
      res([
        { text: ' [Music]', start: 0, end: 5, words: [{ word: ' [Music]', start: 0, end: 5 }] },
        { text: ' ♪ ♪', start: 5, end: 8 },
        { text: ' Thanks for watching!', start: 8, end: 9, no_speech_prob: 0.9, avg_logprob: -1.4 },
        {
          text: ' Real words.',
          start: 9,
          end: 10,
          words: [
            { word: '[_BEG_]', start: 9, end: 9 },
            { word: ' Real', start: 9, end: 9.4 },
            { word: ' words.', start: 9.4, end: 10 },
          ],
        },
      ])
    )
    expect(words.map((w) => w.word)).toEqual(['Real', 'words.'])
  })

  test('token times outside the segment are pulled in; untimed segments spread evenly', () => {
    const words = wordsFromWhisper(
      res([
        {
          text: ' a b',
          start: 2,
          end: 3,
          words: [{ word: ' a', start: 0.5, end: 9 }, { word: ' b' }],
        },
        { text: ' one two', start: 4, end: 6 },
      ])
    )
    expect(words.map((w) => [w.word, w.start, w.end])).toEqual([
      ['a', 2, 2.5],
      ['b', 2.5, 3],
      ['one', 4, 5],
      ['two', 5, 6],
    ])
  })

  test('a decoder loop keeps its first two lines and drops the rest', () => {
    const seg = (text: string) => ({ text, start: 0, end: 1 })
    expect(
      dropLoops([seg(' Go.'), seg(' Go.'), seg(' Go.'), seg(' Go.'), seg(' Stop.')]).map(
        (s) => s.text
      )
    ).toEqual([' Go.', ' Go.', ' Stop.'])
  })
})

describe('chunkBounds', () => {
  test('a short take is one chunk', () => {
    expect(chunkBounds(new Float32Array(16000 * 60))).toEqual([0, 16000 * 60])
  })

  test('a long take is cut at the quietest second near each ten minutes', () => {
    const rate = 16000
    const audio = new Float32Array(rate * 25 * 60)
    for (let i = 0; i < audio.length; i++) audio[i] = Math.sin(i / 7) * 0.3
    // Silence at 9:50–9:52 and 20:10–20:12.
    for (const at of [590, 1210]) audio.fill(0, at * rate, (at + 2) * rate)
    const bounds = chunkBounds(audio, rate)
    expect(bounds.length).toBe(4)
    expect(bounds[0]).toBe(0)
    expect(bounds[3]).toBe(audio.length)
    const b1 = (bounds[1] ?? 0) / rate
    const b2 = (bounds[2] ?? 0) / rate
    expect(b1).toBeGreaterThanOrEqual(590)
    expect(b1).toBeLessThanOrEqual(592)
    expect(b2).toBeGreaterThanOrEqual(1210)
    expect(b2).toBeLessThanOrEqual(1212)
  })
})

describe('assignSpeakers', () => {
  const w = (word: string, start: number, end: number) => ({
    word,
    punctuated_word: word,
    start,
    end,
  })
  test('the turn covering most of a word wins; gaps take the nearest turn within a second', () => {
    const out = assignSpeakers(
      [w('a', 0.1, 0.5), w('b', 1.8, 2.4), w('c', 3.2, 3.4), w('d', 9, 9.5)],
      [
        { start: 0, end: 2, speaker: 4 },
        { start: 2, end: 3, speaker: 7 },
      ]
    )
    expect(out.map((x) => x.speaker)).toEqual([4, 7, 7, undefined])
  })
})

describe('heardFromCached', () => {
  test('voices come from the turns and rank by talk time; terms fix casing', () => {
    const { segments, languages } = heardFromCached(
      {
        chunks: [
          {
            offsetSec: 0,
            raw: res([
              {
                text: ' Hi Lucy.',
                start: 0,
                end: 1,
                words: [
                  { word: ' Hi', start: 0, end: 0.4 },
                  { word: ' Lucy.', start: 0.4, end: 1 },
                ],
              },
            ]),
          },
          {
            offsetSec: 600,
            raw: res(
              [
                {
                  text: ' Hola, que tal, how have you been all this time?',
                  start: 1,
                  end: 5,
                  words: [
                    { word: ' Hola, que tal, how have you been all this time?', start: 1, end: 5 },
                  ],
                },
              ],
              'spanish'
            ),
          },
        ],
        turns: [
          { start: 0, end: 1, speaker: 0 },
          { start: 601, end: 605, speaker: 1 },
        ],
      },
      { terms: ['LUCY'] }
    )
    expect(segments.map((s) => [s.t, s.speaker, s.text])).toEqual([
      [0, 2, 'Hi LUCY.'],
      [601000, 1, 'Hola, que tal, how have you been all this time?'],
    ])
    expect(languages).toEqual(['english', 'spanish'])
  })

  test('without turns, no line carries a voice', () => {
    const { segments } = heardFromCached({
      chunks: [{ offsetSec: 0, raw: res([{ text: ' Just me.', start: 0, end: 1 }]) }],
      turns: null,
    })
    expect(segments).toEqual([{ t: 0, d: 1000, text: 'Just me.' }])
  })
})

describe('settings', () => {
  test('languages: BCP-47 down to Whisper codes, multi means auto', () => {
    expect(whisperLanguage(undefined)).toBe('auto')
    expect(whisperLanguage('multi')).toBe('auto')
    expect(whisperLanguage('en-US')).toBe('en')
    expect(whisperLanguage('ES')).toBe('es')
  })
  test('terms become a short glossary prompt', () => {
    expect(promptFromTerms([])).toBeUndefined()
    expect(promptFromTerms(['Steven', 'DaySmart', 'LUCY'])).toBe('Steven, DaySmart, LUCY.')
    expect(
      (promptFromTerms(Array.from({ length: 200 }, (_, i) => `Term${i}`)) ?? '').length
    ).toBeLessThanOrEqual(601)
  })
  test('the newest g++ each CUDA accepts', () => {
    expect(maxGccFor('12.4')).toBe(13)
    expect(maxGccFor('12.9')).toBe(14)
    expect(maxGccFor('13.0')).toBe(15)
  })
})

describe('the offline guard', () => {
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('here') })
  afterAll(() => server.stop(true))

  test('loopback passes, anything else is refused, and release restores fetch', async () => {
    const real = globalThis.fetch
    const release = enforceOffline()
    try {
      expect(globalThis.fetch).not.toBe(real)
      expect(await (await fetch(`http://127.0.0.1:${server.port}/`)).text()).toBe('here')
      await expect(fetch('https://api.deepgram.com/v1/listen')).rejects.toBeInstanceOf(
        OfflineViolationError
      )
      await expect(fetch(new URL('https://example.com/'))).rejects.toThrow(/example\.com/)
      // Nested holds stack: the inner release leaves the guard up.
      const inner = enforceOffline()
      inner()
      await expect(fetch('https://example.com/')).rejects.toBeInstanceOf(OfflineViolationError)
    } finally {
      release()
    }
    expect(globalThis.fetch).toBe(real)
  })

  test('loopback detection and the child environment', () => {
    expect(isLoopback('http://localhost:9/x')).toBe(true)
    expect(isLoopback('http://[::1]:9/')).toBe(true)
    expect(isLoopback('http://127.0.0.2/')).toBe(false)
    expect(isLoopback('https://huggingface.co/')).toBe(false)
    const env = offlineChildEnv({ PATH: '/bin', HTTPS_PROXY: 'http://p:1', http_proxy: 'x' })
    expect(env.HTTPS_PROXY).toBeUndefined()
    expect(env.http_proxy).toBeUndefined()
    expect(env.HF_HUB_OFFLINE).toBe('1')
    expect(env.PATH).toBe('/bin')
  })
})
