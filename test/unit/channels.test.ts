import { describe, expect, test } from 'bun:test'
import { channelsSpec, dropBleed, mixDown, parseChannels } from '../../src/channels.ts'
import {
  deepgramTranscriber,
  transcriptFromChannels,
  type DeepgramWord,
  type FetchLike,
} from '../../src/deepgram.ts'

/** Words: `[start s, text]`, each 0.3 s apart, an optional diarizer speaker. */
function words(start: number, text: string, speaker?: number): DeepgramWord[] {
  return text.split(' ').map((w, i) => ({
    word: w.toLowerCase().replace(/[^a-z0-9']/g, ''),
    punctuated_word: w,
    start: start + i * 0.3,
    end: start + i * 0.3 + 0.28,
    ...(speaker === undefined ? {} : { speaker }),
  }))
}

/** A multichannel response, one word list per channel. */
function multichannel(channels: DeepgramWord[][]) {
  return {
    metadata: {
      request_id: 'req-mc',
      duration: 60,
      channels: channels.length,
      models: ['a', 'b'],
      model_info: {
        b: { name: 'entity-detector', version: '1' },
        a: { name: 'general-nova-3', version: '2026-11-13.1', arch: 'nova-3' },
      },
    },
    results: { channels: channels.map((w) => ({ alternatives: [{ transcript: 'x', words: w }] })) },
  }
}

/** 16 kHz PCM: a tone where `on` says (seconds), digital silence elsewhere. */
function sound(seconds: number, on: [number, number][]): Float32Array {
  const pcm = new Float32Array(seconds * 16000)
  for (const [a, b] of on)
    for (let i = Math.floor(a * 16000); i < Math.min(pcm.length, b * 16000); i++)
      pcm[i] = 0.3 * Math.sin((i * 2 * Math.PI * 220) / 16000)
  return pcm
}

const SAL_AND_CALL = parseChannels('Sal,*')

describe('channel spec', () => {
  test('names and *, one entry per channel, canonical back', () => {
    expect(parseChannels(' Sal , * ')).toEqual([{ kind: 'named', name: 'Sal' }, { kind: 'voices' }])
    expect(channelsSpec(parseChannels('Sal,*'))).toBe('Sal,*')
    expect(() => parseChannels('Sal,,*')).toThrow(/one entry per channel/)
    expect(() => parseChannels('')).toThrow()
  })

  test('mixDown averages channels', () => {
    const mix = mixDown([Float32Array.from([1, 0]), Float32Array.from([0, 1, 1])])
    expect(Array.from(mix)).toEqual([0.5, 0.5, 0.5])
  })
})

describe('multichannel transcript', () => {
  test('the named channel is one known voice, S1; the other channel diarized, ranked by talk', () => {
    const res = multichannel([
      [
        ...words(0, 'Morning everyone, thanks for joining.'),
        ...words(20, 'Can you send the logs?'),
      ],
      [
        ...words(5, 'Morning Sal, I finished the billing export.', 0),
        ...words(10, 'I am still on the Safari bug, it is a tricky one.', 1),
        ...words(25, 'Sure, I will send them.', 1),
      ],
    ])
    const t = transcriptFromChannels(res, SAL_AND_CALL)
    expect(t.segments.map((s) => [s.t, s.speaker, s.text])).toEqual([
      [0, 1, 'Morning everyone, thanks for joining.'],
      [5000, 3, 'Morning Sal, I finished the billing export.'],
      [10000, 2, 'I am still on the Safari bug, it is a tricky one.'],
      [20000, 1, 'Can you send the logs?'],
      [25000, 2, 'Sure, I will send them.'],
    ])
    expect(t.speakers.map((s) => [s.id, s.name])).toEqual([
      [1, 'Sal'],
      [2, undefined],
      [3, undefined],
    ])
    expect(t.voices).toEqual([
      { id: 1, channel: 0, name: 'Sal' },
      { id: 2, channel: 1 },
      { id: 3, channel: 1 },
    ])
    expect(t.label).toBe(
      "Deepgram nova-3, channel 1 is Sal; channel 2's voices told apart by its diarizer"
    )
  })

  test("bleed: the mic's copy of the call is dropped from the named channel, Sal's own words stay", () => {
    const call = [
      ...words(5, 'The new onboarding flow is ready for testing.', 0),
      ...words(12, 'Okay.', 0),
    ]
    // Sal's mic hears the call 30 ms late and slightly differently ("onboard"), and says his own line.
    const echo = words(5.03, 'The new onboard flow is ready for testing.')
    const res = multichannel([
      [
        ...words(0, 'Next item is onboarding.'),
        ...echo,
        ...words(20, 'Great, I will try it tonight.'),
      ],
      call,
    ])
    const t = transcriptFromChannels(res, SAL_AND_CALL)
    expect(t.segments.filter((s) => s.speaker === 1).map((s) => s.text)).toEqual([
      'Next item is onboarding.',
      'Great, I will try it tonight.',
    ])
    expect(t.bleedWords).toBe(8)
    // The call keeps every word.
    expect(t.segments.filter((s) => s.speaker === 2).map((s) => s.text)).toEqual([
      'The new onboarding flow is ready for testing.',
      'Okay.',
    ])
  })

  test('a lone echo is bleed when it stands alone, speech when it sits inside what Sal said', () => {
    const other = [...words(10, 'yeah'), ...words(30, 'okay')]
    // "okay" at 30 s alone on the mic = the call's okay; "yeah" inside Sal's sentence = Sal's own.
    const own = [...words(9.4, 'so yeah we ship it'), ...words(30.02, 'okay')]
    const { kept, dropped } = dropBleed(own, other)
    expect(kept.map((w) => w.word)).toEqual(['so', 'yeah', 'we', 'ship', 'it'])
    expect(dropped).toBe(1)
  })

  test('a silent channel adds no voice; words over silence on a channel are dropped', () => {
    const quiet = multichannel([words(0, 'Just me reviewing the new screen today.'), []])
    const t = transcriptFromChannels(quiet, SAL_AND_CALL)
    expect(t.speakers.map((s) => s.name ?? `S${s.id}`)).toEqual(['Sal'])
    expect(t.segments.every((s) => s.speaker === 1)).toBe(true)

    // The engine printed words on channel 2, but channel 2's audio is digital silence.
    const phantom = multichannel([
      words(0, 'Just me reviewing the new screen today.'),
      words(4, 'Thank you for watching the video.', 0),
    ])
    const audio = [sound(10, [[0, 3]]), sound(10, [])]
    const judged = transcriptFromChannels(phantom, SAL_AND_CALL, { audio })
    expect(judged.voices).toEqual([{ id: 1, channel: 0, name: 'Sal' }])
    expect(judged.segments).toHaveLength(1)

    // A muted mic: only the call's voices, numbered from 1.
    const muted = transcriptFromChannels(
      multichannel([[], words(1, 'Hello there.', 0)]),
      SAL_AND_CALL
    )
    expect(muted.voices).toEqual([{ id: 1, channel: 1 }])
  })

  test('the transcriber asks for multichannel, sends both channels, and needs them', async () => {
    let url = ''
    let channelsInWav = 0
    const fake: FetchLike = async (u, init) => {
      url = u
      const body = init.body
      if (body instanceof Blob)
        channelsInWav = new DataView(await body.arrayBuffer()).getUint16(22, true)
      return new Response(
        JSON.stringify(multichannel([words(0, 'Hi all.'), words(2, 'Hey Sal.', 0)])),
        { status: 200 }
      )
    }
    const t = deepgramTranscriber({ apiKey: 'k', fetch: fake, channels: SAL_AND_CALL })
    expect(t.channels).toBe(2)
    const left = sound(4, [[0, 1]])
    const right = sound(4, [[2, 3]])
    const heard = await t.run(mixDown([left, right]), {
      sampleRate: 16000,
      onProgress: () => undefined,
      channels: [left, right],
    })
    expect(url).toContain('multichannel=true')
    expect(url).toContain('diarize_model=latest')
    expect(channelsInWav).toBe(2)
    const segs = heard && !Array.isArray(heard) ? heard.segments : []
    expect(segs.map((s) => [s.speaker, s.text])).toEqual([
      [1, 'Hi all.'],
      [2, 'Hey Sal.'],
    ])
    await expect(t.run(left, { sampleRate: 16000, onProgress: () => undefined })).rejects.toThrow(
      /names 2 channel/
    )
  })
})
