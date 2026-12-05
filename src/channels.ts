/**
 * Recordings whose channels hold different people: a recorder that puts the
 * local mic on the left and the call (system audio) on the right. Pure and
 * browser-safe. The spec says, per channel, either who it is (one known
 * voice, "Sal") or `*` (anyone: the diarizer tells the voices apart). The
 * engine-specific part (Deepgram's multichannel response) lives in deepgram.ts.
 */

/** What one channel holds. */
export type ChannelRole =
  /** One known voice: every word on the channel is theirs. */
  | { kind: 'named'; name: string }
  /** Anyone: voices told apart by the diarizer, numbered. */
  | { kind: 'voices' }

/** Most channels a spec may name. */
const MAX_CHANNELS = 8

/**
 * `"Sal,*"` → channel 0 is Sal, channel 1 is diarized. Entries are separated
 * by commas; `*` is "anyone". Throws an Error saying what's wrong.
 */
export function parseChannels(spec: string): ChannelRole[] {
  const parts = spec.split(',').map((p) => p.trim())
  if (!spec.trim() || parts.some((p) => !p)) {
    throw new Error(`"${spec}" isn't a channel list: give one entry per channel, like "Sal,*"`)
  }
  if (parts.length > MAX_CHANNELS) throw new Error(`at most ${MAX_CHANNELS} channels`)
  return parts.map((p) => (p === '*' ? { kind: 'voices' } : { kind: 'named', name: p }))
}

/** The spec back as text, canonical: what a cache key and a label carry. */
export function channelsSpec(roles: ChannelRole[]): string {
  return roles.map((r) => (r.kind === 'named' ? r.name : '*')).join(',')
}

/** The fields bleed detection reads; anything else on a word rides along. */
export interface TimedWord {
  word: string
  start: number
  end: number
}

/** A channel's word and another channel's same word this close (seconds) are one sound heard twice. */
export const BLEED_WINDOW_SEC = 1
/** Words closer than this (seconds) belong to one stretch of speech. */
const STRETCH_GAP_SEC = 1.5
/** Unmatched words this few, beside bleed, are bleed the engine heard differently. */
const SANDWICH_MAX = 2
/** "While the other channel spoke" allows this much slack either side (seconds). */
const OVERLAP_SLACK_SEC = 0.25

function norm(word: string): string {
  return word.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '')
}

/** One word heard twice, maybe cut differently ("onboard" / "onboarding"). */
function same(a: string, b: string): boolean {
  if (a === b) return true
  const [short, long] = a.length < b.length ? [a, b] : [b, a]
  return short.length >= 4 && long.startsWith(short)
}

/**
 * `own` without the words that are really `other`'s, picked up by `own`'s
 * microphone: a mic without headphones hears the call. A word of `own` is an
 * echo when `other` has the same word within BLEED_WINDOW_SEC of it; a run of
 * two or more echoes is bleed, and so is a lone echo standing apart from
 * everything else `own` said (an "okay" the call said and the mic caught).
 * One or two words beside bleed, said while the other channel was speaking
 * and with no other speech of `own` on their other side, go too: the engine
 * heard the same sentence a little differently on each channel. A lone echo inside `own`'s real speech stays:
 * two people say "yeah" at once.
 */
export function dropBleed<W extends TimedWord>(
  own: W[],
  other: TimedWord[]
): { kept: W[]; dropped: number } {
  if (!own.length || !other.length) return { kept: own, dropped: 0 }
  const theirs = other
    .map((w) => ({ key: norm(w.word), start: w.start, end: w.end }))
    .filter((w) => w.key)
    .sort((a, b) => a.start - b.start)

  // First word of `theirs` that starts at or after `t`.
  const from = (t: number): number => {
    let lo = 0
    let hi = theirs.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if ((theirs[mid]?.start ?? 0) < t) lo = mid + 1
      else hi = mid
    }
    return lo
  }
  const echo = own.map((w) => {
    const key = norm(w.word)
    if (!key) return false
    for (let j = from(w.start - BLEED_WINDOW_SEC); j < theirs.length; j++) {
      const t = theirs[j]
      if (!t || t.start > w.start + BLEED_WINDOW_SEC) break
      if (same(t.key, key)) return true
    }
    return false
  })

  // Whether the other channel was speaking while `w` was said.
  const overlapped = (w: W): boolean => {
    for (let j = from(w.start - 30); j < theirs.length; j++) {
      const t = theirs[j]
      if (!t || t.start > w.end + OVERLAP_SLACK_SEC) break
      if (t.end >= w.start - OVERLAP_SLACK_SEC) return true
    }
    return false
  }
  const near = (a: W | undefined, b: W | undefined): boolean =>
    Boolean(a && b && b.start - a.end < STRETCH_GAP_SEC)
  const drop = new Array<boolean>(own.length).fill(false)
  // Runs of echoes.
  for (let i = 0; i < own.length;) {
    if (!echo[i]) {
      i++
      continue
    }
    let j = i
    while (j + 1 < own.length && echo[j + 1]) j++
    const alone = !near(own[i - 1], own[i]) && !near(own[j], own[j + 1])
    if (j > i || alone) for (let k = i; k <= j; k++) drop[k] = true
    i = j + 1
  }
  // A few words beside bleed with nothing of `own`'s own speech on their other side.
  const echoes = drop.slice()
  for (let i = 0; i < own.length;) {
    if (echoes[i]) {
      i++
      continue
    }
    let j = i
    while (j + 1 < own.length && !echoes[j + 1]) j++
    const before = i > 0 && echoes[i - 1] && near(own[i - 1], own[i])
    const after = j + 1 < own.length && echoes[j + 1] && near(own[j], own[j + 1])
    const aloneBefore = !near(own[i - 1], own[i])
    const aloneAfter = !near(own[j], own[j + 1])
    const during = own.slice(i, j + 1).every(overlapped)
    if (
      j - i + 1 <= SANDWICH_MAX &&
      during &&
      ((before && (after || aloneAfter)) || (after && aloneBefore))
    )
      for (let k = i; k <= j; k++) drop[k] = true
    i = j + 1
  }
  const kept = own.filter((_, i) => !drop[i])
  return { kept, dropped: own.length - kept.length }
}

/** Channels averaged into one: what a mono pipeline hears. */
export function mixDown(channels: Float32Array[]): Float32Array {
  const first = channels[0]
  if (!first) return new Float32Array(0)
  if (channels.length === 1) return first
  const length = Math.max(...channels.map((c) => c.length))
  const out = new Float32Array(length)
  for (const ch of channels)
    for (let i = 0; i < ch.length; i++) out[i] = (out[i] ?? 0) + (ch[i] ?? 0)
  const n = channels.length
  for (let i = 0; i < length; i++) out[i] = (out[i] ?? 0) / n
  return out
}
