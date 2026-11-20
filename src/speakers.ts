import type { Speaker, TranscriptSegment } from './types.js'

/**
 * Voices: who said a line, by rank, and by name once someone says who they
 * are. Pure. Ranks are per take (a diarizer numbers the voices of one file);
 * names are given after the fact, without transcribing again (`vtp name`).
 */

/** A line with no reported length counts this long per word toward talk time. */
const WORD_MS = 380

/** Talk time per voice, ranked as the lines already carry it, with any names `known` gives. */
export function speakerStats(lines: TranscriptSegment[], known: Speaker[] = []): Speaker[] {
  const talk = new Map<number, number>()
  for (const line of lines) {
    if (line.speaker === undefined) continue
    const ms = line.d ?? line.text.split(/\s+/).filter(Boolean).length * WORD_MS
    talk.set(line.speaker, (talk.get(line.speaker) ?? 0) + ms)
  }
  const names = new Map(known.filter((s) => s.name).map((s) => [s.id, s.name]))
  return [...talk.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([id, talkMs]) => {
      const name = names.get(id)
      return { id, ...(name ? { name } : {}), talkMs: Math.round(talkMs) }
    })
}

/**
 * Renumber raw diarizer ids (any integers, in any order) to ranks: 1 is who
 * spoke the most, ties to whoever spoke first. `talk` is time per raw id.
 */
export function rankByTalk(
  talk: Map<number, number>,
  firstHeard: Map<number, number>
): Map<number, number> {
  const ids = [...talk.keys()].sort(
    (a, b) =>
      (talk.get(b) ?? 0) - (talk.get(a) ?? 0) ||
      (firstHeard.get(a) ?? 0) - (firstHeard.get(b) ?? 0) ||
      a - b
  )
  return new Map(ids.map((id, i) => [id, i + 1]))
}

/** How a voice is written in front of its lines: its name, else `S1`. */
export function speakerTag(id: number, speakers: Speaker[] | undefined): string {
  const name = speakers?.find((s) => s.id === id)?.name?.trim()
  return name || `S${id}`
}

/**
 * Give voices names: `{ 1: 'Sal', 2: 'Steven' }`. A blank name takes one
 * away. Ranks the take doesn't have are refused, so a typo can't name a voice
 * nobody heard.
 */
export function nameSpeakers(
  speakers: Speaker[],
  names: Record<number, string>
): { speakers: Speaker[]; unknown: number[] } {
  const unknown = Object.keys(names)
    .map(Number)
    .filter((id) => !speakers.some((s) => s.id === id))
  const out = speakers.map((s) => {
    if (!(s.id in names)) return s
    const name = names[s.id]?.trim()
    const { name: _old, ...rest } = s
    return name ? { ...rest, name } : rest
  })
  return { speakers: out, unknown }
}
