import { OfflineViolationError } from '../errors.js'

/**
 * Offline mode's promise is that nothing leaves the machine. The library's
 * only network path is `fetch` (Deepgram, token minting); the engine is
 * spoken to on loopback. While the guard is up, `fetch` to anything but
 * 127.0.0.1 / ::1 / localhost throws instead of connecting, so a code path
 * someone adds later fails loudly rather than leaking a recording.
 */

const LOOPBACK = new Set(['127.0.0.1', '::1', '[::1]', 'localhost'])

export function isLoopback(url: string | URL): boolean {
  try {
    const u = typeof url === 'string' ? new URL(url) : url
    return (u.protocol === 'http:' || u.protocol === 'https:') && LOOPBACK.has(u.hostname)
  } catch {
    return false
  }
}

function urlOf(input: string | URL | Request): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.href
  return input.url
}

/** Environment for a child process in offline mode: no proxy to route through, every hub told it's offline. */
export function offlineChildEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env }
  for (const k of Object.keys(out)) {
    if (/^(https?|all|ftp)_proxy$/i.test(k)) delete out[k]
  }
  return { ...out, HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', NO_PROXY: '*' }
}

let depth = 0
let original: typeof fetch | undefined

/**
 * Refuse every non-loopback fetch until the returned function is called.
 * Nested calls stack; the last release restores the real fetch.
 */
export function enforceOffline(): () => void {
  if (depth++ === 0) {
    original = globalThis.fetch
    const real = original
    const guarded = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = urlOf(input)
      if (!isLoopback(url)) {
        let host = url
        try {
          host = new URL(url).host
        } catch {
          // keep the raw string
        }
        return Promise.reject(
          new OfflineViolationError(
            `offline mode refused a network request to ${host}`,
            'this is a bug in vtp: nothing in an offline run should reach the network. Report it; run without --offline only if the recording may leave this machine'
          )
        )
      }
      return real(input, init)
    }
    globalThis.fetch = Object.assign(guarded, real)
  }
  let released = false
  return () => {
    if (released) return
    released = true
    if (--depth === 0 && original) {
      globalThis.fetch = original
      original = undefined
    }
  }
}
