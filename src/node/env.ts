import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { MissingKeyError } from './errors.js'

/**
 * Where the Deepgram key comes from: the environment first, then this
 * package's own `.env` (found from where the code lives, not the working
 * directory, so `vtp` run from any folder finds it). The value is never
 * printed; a fingerprint names it.
 */

/** The package root: two levels up from src/node or dist/node. */
export const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
export const PACKAGE_ENV = join(PACKAGE_ROOT, '.env')

const keySchema = z.string().trim().min(20, 'too short to be a Deepgram key')

export interface ResolvedKey {
  key: string
  /** `env` or the .env file it came from. */
  source: string
  /** First 12 hex of its sha256, as the `keys` vault prints it. */
  fingerprint: string
}

export function fingerprint(key: string): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 12)
}

/** KEY=value lines; quotes stripped, comments and blanks skipped. */
export function parseDotenv(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line)
    if (!m?.[1]) continue
    let value = (m[2] ?? '').trim()
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1)
    else value = value.replace(/\s+#.*$/, '')
    out[m[1]] = value
  }
  return out
}

/** The key, or null when neither place has one. Throws when one is there but malformed. */
export function findDeepgramKey(env: NodeJS.ProcessEnv = process.env): ResolvedKey | null {
  const candidates: [string, string | undefined][] = [['env', env.DEEPGRAM_API_KEY]]
  if (existsSync(PACKAGE_ENV)) {
    candidates.push([PACKAGE_ENV, parseDotenv(readFileSync(PACKAGE_ENV, 'utf8')).DEEPGRAM_API_KEY])
  }
  for (const [source, value] of candidates) {
    if (!value) continue
    const parsed = keySchema.safeParse(value)
    if (!parsed.success) {
      throw new MissingKeyError(
        `DEEPGRAM_API_KEY from ${source} isn't usable (${parsed.error.issues[0]?.message ?? 'invalid'})`,
        KEY_HINT
      )
    }
    return { key: parsed.data, source, fingerprint: fingerprint(parsed.data) }
  }
  return null
}

export const KEY_HINT = `set DEEPGRAM_API_KEY, or put it in ${PACKAGE_ENV} (Sal's key vault: \`keys env video-to-prompt\`, or \`keys new deepgram --project video-to-prompt\` to mint one); or run with --no-transcribe`

export function requireDeepgramKey(env: NodeJS.ProcessEnv = process.env): ResolvedKey {
  const found = findDeepgramKey(env)
  if (!found) throw new MissingKeyError('no Deepgram key found', KEY_HINT)
  return found
}
