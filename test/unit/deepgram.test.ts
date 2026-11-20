import { describe, expect, test } from 'bun:test'
import {
  cleanKeyterms,
  deepgramError,
  deepgramParams,
  deepgramTranscriber,
  linesFromWords,
  matchKeytermCase,
  mintDeepgramToken,
  parseDeepgram,
  transcriptFromDeepgram,
  type DeepgramWord,
  type FetchLike,
} from '../../src/deepgram.ts'

/** Words as Deepgram sends them: `[speaker, start s, text]`, each 0.3 s long. */
function words(spec: [number, number, string][]): DeepgramWord[] {
  return spec.flatMap(([speaker, start, text]) =>
    text.split(' ').map((w, i) => ({
      word: w.toLowerCase().replace(/[^a-z0-9']/g, ''),
      punctuated_word: w,
      start: start + i * 0.3,
      end: start + i * 0.3 + 0.28,
      confidence: 0.99,
      speaker,
      speaker_confidence: 0.9,
    }))
  )
}

function response(w: DeepgramWord[]) {
  return {
    metadata: {
      request_id: 'req-1',
      duration: 61.5,
      channels: 1,
      models: ['m1'],
      model_info: { m1: { name: 'general-nova-3', version: '2026-11-13.1', arch: 'nova-3' } },
    },
    results: { channels: [{ alternatives: [{ transcript: 'x', words: w }] }] },
  }
}

describe('deepgram request', () => {
  test('asks for the best model with diarization, formatting, keyterms, private by default', () => {
    const q = deepgramParams({
      keyterms: ['Steven', ' DaySmart ', 'steven', 'Frozen Ropes', 'LUCY:2'],
    })
    expect(q.get('model')).toBe('nova-3')
    expect(q.get('language')).toBe('en')
    expect(q.get('diarize_model')).toBe('latest')
    expect(q.get('diarize')).toBeNull()
    expect(q.get('smart_format')).toBe('true')
    expect(q.get('utterances')).toBe('true')
    expect(q.get('mip_opt_out')).toBe('true')
    expect(q.getAll('keyterm')).toEqual(['Steven', 'DaySmart', 'Frozen Ropes', 'LUCY'])
    expect(q.toString()).toContain('keyterm=Frozen+Ropes')
  })

  test('options come through; opting in to model improvement drops the flag', () => {
    const q = deepgramParams({
      model: 'nova-3-medical',
      language: 'es',
      diarize: false,
      mipOptOut: false,
    })
    expect(q.get('model')).toBe('nova-3-medical')
    expect(q.get('language')).toBe('es')
    expect(q.get('diarize_model')).toBeNull()
    expect(q.get('mip_opt_out')).toBeNull()
  })

  test('keyterms are capped at 100', () => {
    expect(cleanKeyterms(Array.from({ length: 150 }, (_, i) => `term${i}`))).toHaveLength(100)
  })

  test('a refusal says what to do', () => {
    expect(
      deepgramError(401, '{"err_code":"INVALID_AUTH","err_msg":"Invalid credentials."}')
    ).toContain('Invalid credentials.')
    expect(deepgramError(401, '')).toContain('keys')
    expect(deepgramError(400, '{"category":"x","message":"Keyterm limit exceeded."}')).toContain(
      'Keyterm limit exceeded.'
    )
  })
})

describe('deepgram words → lines', () => {
  test('voices are ranked by talk time, lines break at turns and sentence ends', () => {
    const lines = linesFromWords(
      words([
        [0, 0, 'Hi there.'],
        [1, 1, 'Hey. So I wanted to walk through the DASH calendar with you today.'],
        [1, 6, 'It has two lanes, which is fine.'],
        [0, 10, 'Okay.'],
      ])
    )
    expect(lines.map((l) => [l.speaker, l.text])).toEqual([
      [2, 'Hi there.'],
      [1, 'Hey. So I wanted to walk through the DASH calendar with you today.'],
      [1, 'It has two lanes, which is fine.'],
      [2, 'Okay.'],
    ])
    expect(lines[0]?.t).toBe(0)
    expect(lines[1]?.t).toBe(1000)
    expect(lines[1]?.d).toBe(Math.round((1 + 12 * 0.3 + 0.28) * 1000) - 1000)
  })

  test('a long pause inside one voice starts a new line; a long run splits at a comma', () => {
    const pause = linesFromWords(
      words([
        [0, 0, 'First part'],
        [0, 3, 'second part'],
      ])
    )
    expect(pause.map((l) => l.text)).toEqual(['First part', 'second part'])
    const long = Array.from({ length: 60 }, (_, i) => (i === 55 ? 'word,' : 'word')).join(' ')
    const run = linesFromWords(words([[0, 0, long]]))
    expect(run.length).toBe(2)
    expect(run[0]?.text.endsWith('word,')).toBe(true)
  })

  test('no diarization: no speaker on any line', () => {
    const plain = words([[0, 0, 'Just one voice here.']]).map(({ speaker: _s, ...w }) => w)
    expect(linesFromWords(plain)[0]?.speaker).toBeUndefined()
  })

  test('a response maps to lines, voices, request id, billing and a label', () => {
    const t = transcriptFromDeepgram(
      parseDeepgram(
        response(
          words([
            [0, 0, 'Hello Steven.'],
            [1, 2, 'Hi Sal, good to see you.'],
          ])
        )
      )
    )
    expect(t.requestId).toBe('req-1')
    expect(t.durationMs).toBe(61500)
    expect(t.label).toBe('Deepgram nova-3, voices told apart by its diarizer')
    expect(t.model).toBe('general-nova-3 2026-11-13.1')
    expect(t.speakers.map((s) => s.id)).toEqual([1, 2])
    expect(t.segments).toHaveLength(2)
  })

  test("keyterms keep the caller's spelling where the engine capitalized them its own way", () => {
    const terms = ['LUCY', 'DASH', 'Frozen Ropes', 'DaySmart']
    expect(
      matchKeytermCase('Now this is Lucy. A dash of Dash, frozen ropes, Daysmart.', terms)
    ).toBe('Now this is LUCY. A dash of DASH, frozen ropes, DaySmart.')
    expect(matchKeytermCase('Lucylike Lucy', terms)).toBe('Lucylike LUCY')
    const t = transcriptFromDeepgram(
      parseDeepgram(response(words([[0, 0, 'I have Lucy open.']]))),
      {
        keyterms: ['LUCY'],
      }
    )
    expect(t.segments[0]?.text).toBe('I have LUCY open.')
  })

  test('an unreadable response names the problem', () => {
    expect(() => parseDeepgram({ metadata: {} })).toThrow(/can't read/)
  })
})

describe('deepgram transcriber', () => {
  const audio = new Float32Array(16000)
  const ctx = {
    sampleRate: 16000,
    onProgress: () => undefined,
    clip: { name: 'a.mp4', index: 1, hash: 'h1' },
  }

  test('a browser authenticates with a short-lived token (Bearer) and sends WAV', async () => {
    const seen: { auth: string | null; type: string | null; url: string }[] = []
    const fake: FetchLike = async (url, init) => {
      const headers = new Headers(init.headers)
      seen.push({ auth: headers.get('authorization'), type: headers.get('content-type'), url })
      return new Response(JSON.stringify(response(words([[0, 0, 'Hello.']]))), { status: 200 })
    }
    const t = deepgramTranscriber({
      fetchToken: async () => 'jwt-1',
      fetch: fake,
      keyterms: ['LUCY'],
    })
    const heard = await t.run(audio, ctx)
    expect(seen[0]?.auth).toBe('Bearer jwt-1')
    expect(seen[0]?.type).toBe('audio/wav')
    expect(seen[0]?.url).toContain('keyterm=LUCY')
    expect(heard && !Array.isArray(heard) ? heard.requestId : undefined).toBe('req-1')
  })

  test('a server uses its key (Token); a cached answer never reaches the network', async () => {
    let calls = 0
    const kept = new Map<string, unknown>()
    const fake: FetchLike = async (_url, init) => {
      calls++
      expect(new Headers(init.headers).get('authorization')).toBe('Token k')
      return new Response(JSON.stringify(response(words([[0, 0, 'Hello.']]))), { status: 200 })
    }
    const heardLog: { fromCache: boolean; billedMs: number }[] = []
    const opts = {
      apiKey: 'k',
      fetch: fake,
      cached: async (key: string | undefined) => (key ? (kept.get(key) ?? null) : null),
      onResponse: (raw: unknown, key: string | undefined) => {
        if (key) kept.set(key, raw)
      },
      onHeard: (h: { fromCache: boolean; billedMs: number }) => heardLog.push(h),
    }
    await deepgramTranscriber(opts).run(audio, ctx)
    await deepgramTranscriber(opts).run(audio, ctx)
    expect(calls).toBe(1)
    expect(heardLog.map((h) => [h.fromCache, h.billedMs])).toEqual([
      [false, 61500],
      [true, 61500],
    ])
  })

  test('a refused key fails with the fix in the message', async () => {
    const fake: FetchLike = async () =>
      new Response('{"err_msg":"Invalid credentials."}', { status: 401 })
    await expect(
      deepgramTranscriber({ apiKey: 'bad', fetch: fake }).run(audio, ctx)
    ).rejects.toThrow(/401: Invalid credentials\..*keys/)
  })

  test('needs a key or a token source', () => {
    expect(() => deepgramTranscriber({})).toThrow(/apiKey|fetchToken/)
  })

  test('mintDeepgramToken asks /v1/auth/grant with the key and a bounded ttl', async () => {
    let body = ''
    const fake: FetchLike = async (_url, init) => {
      body = String(init.body)
      expect(new Headers(init.headers).get('authorization')).toBe('Token k')
      return new Response(JSON.stringify({ access_token: 'jwt', expires_in: 3600 }), {
        status: 200,
      })
    }
    expect(await mintDeepgramToken('k', { ttlSeconds: 99999, fetch: fake })).toEqual({
      token: 'jwt',
      expiresIn: 3600,
    })
    expect(JSON.parse(body)).toEqual({ ttl_seconds: 3600 })
  })
})
