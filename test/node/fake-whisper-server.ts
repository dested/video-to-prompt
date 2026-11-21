#!/usr/bin/env bun
/**
 * A stand-in for whisper.cpp's whisper-server, for tests: same flags, same
 * /health and /inference, a fixed verbose_json answer. Each launch appends a
 * line to $FAKE_WHISPER_LOG so a test can count model loads.
 */
import { appendFileSync } from 'node:fs'

const args = process.argv.slice(2)
if (args.includes('--help') || args.includes('-h')) {
  console.error('usage: whisper-server [options]\n  -m FNAME, --model FNAME')
  process.exit(0)
}
const port = Number(args[args.indexOf('--port') + 1])
const log = process.env.FAKE_WHISPER_LOG
if (log) appendFileSync(log, `launch ${args.join(' ')}\n`)
console.error('ggml_cuda_init: found 1 CUDA devices:')
console.error('  Device 0: Fake GPU, compute capability 8.9')

Bun.serve({
  hostname: '127.0.0.1',
  port,
  async fetch(req) {
    const url = new URL(req.url)
    if (url.pathname === '/health') return Response.json({ status: 'ok' })
    if (url.pathname !== '/inference') return new Response('not found', { status: 404 })
    const form = await req.formData()
    const file = form.get('file')
    if (!(file instanceof Blob)) return Response.json({ error: 'no file' })
    const duration = (file.size - 44) / 2 / 16000
    if (log) appendFileSync(log, `inference ${form.get('language')} ${duration.toFixed(1)}s\n`)
    return Response.json({
      task: 'transcribe',
      language: 'english',
      duration,
      text: ' Hello there. General Kenobi.',
      segments: [
        {
          id: 0,
          text: ' Hello there.',
          start: 0.5,
          end: 1.6,
          words: [
            { word: ' Hello', start: 0.5, end: 0.9, probability: 0.9 },
            { word: ' there', start: 0.9, end: 1.4, probability: 0.9 },
            { word: '.', start: 1.4, end: 1.5, probability: 0.9 },
          ],
          avg_logprob: -0.2,
          no_speech_prob: 0.01,
        },
        {
          id: 1,
          text: ' [Music]',
          start: 2,
          end: 3,
          words: [{ word: ' [Music]', start: 2, end: 3 }],
        },
        {
          id: 2,
          text: ' General Kenobi.',
          start: 3.2,
          end: 4.4,
          words: [
            { word: ' General', start: 3.2, end: 3.7, probability: 0.9 },
            { word: ' Ken', start: 3.7, end: 4.0, probability: 0.9 },
            { word: 'obi', start: 4.0, end: 4.3, probability: 0.9 },
            { word: '.', start: 4.3, end: 4.4, probability: 0.9 },
          ],
          avg_logprob: -0.2,
          no_speech_prob: 0.01,
        },
      ],
    })
  },
})
