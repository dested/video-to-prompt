import { describe, expect, test } from 'bun:test'
import { chronicOutlines } from '../../src/outline.ts'
import { Selector } from '../../src/select.ts'
import type { Signature } from '../../src/signature.ts'
import { flat, paint } from './helpers.ts'

const STEP = 250

/**
 * A call screen: a dark gallery with one tile; `lit` draws the active-speaker
 * border around it. The border's shade varies with `shade` the way a real one
 * does against a moving picture, so no two flips look exactly alike.
 */
function gallery(lit: boolean, shade = 200): Signature {
  let s = paint(flat(20), 40, 20, 60, 40, 90)
  if (lit) {
    s = paint(s, 39, 19, 62, 1, shade)
    s = paint(s, 39, 60, 62, 1, shade)
    s = paint(s, 39, 19, 1, 42, shade)
    s = paint(s, 100, 19, 1, 42, shade)
  }
  return s
}

/** `seconds` of candidates; the border flips every `flipEvery` seconds. */
function talking(seconds: number, flipEvery: number): { sigs: Signature[]; times: number[] } {
  const sigs: Signature[] = []
  const times: number[] = []
  for (let i = 0; i < (seconds * 1000) / STEP; i++) {
    const t = i * STEP
    times.push(t)
    const flip = Math.floor(t / (flipEvery * 1000))
    sigs.push(gallery(flip % 2 === 1, 110 + ((flip * 37) % 140)))
  }
  return { sigs, times }
}

function frames(sigs: Signature[], times: number[], ignore?: (Uint8Array | null)[]): number {
  const sel = new Selector({ durationMs: (times.at(-1) ?? 0) + STEP })
  sigs.forEach((sig, i) => sel.push(times[i] ?? 0, sig, undefined, { ignore: ignore?.[i] ?? null }))
  sel.finish()
  return sel.picks().length
}

describe('chronic outlines', () => {
  test('a speaker border flipping every few seconds is found, and stops making frames', () => {
    const { sigs, times } = talking(120, 6)
    const masks = chronicOutlines(sigs, times)
    const mid = masks[Math.floor(masks.length / 2)]
    expect(mid).toBeTruthy()
    // The border's cells are masked, the tile inside it is not.
    expect(mid?.[19 * 160 + 60]).toBe(1)
    expect(mid?.[40 * 160 + 70]).toBe(0)
    const without = frames(sigs, times)
    const withMask = frames(sigs, times, masks)
    expect(without).toBeGreaterThan(5)
    expect(withMask).toBeLessThanOrEqual(3)
  })

  test('an outline that appears once (a dialog border) is never chronic', () => {
    const { sigs, times } = talking(120, 1000)
    sigs.splice(200, 40, ...Array.from({ length: 40 }, () => gallery(true)))
    expect(chronicOutlines(sigs, times).every((m) => m === null)).toBe(true)
  })

  test('values changing inside a form, again and again, are not an outline', () => {
    const form = paint(flat(240), 40, 20, 80, 50, 230)
    const sigs: Signature[] = []
    const times: number[] = []
    for (let i = 0; i < 480; i++) {
      times.push(i * STEP)
      // A different record every 5 s: a few values scattered through the form change.
      const rec = Math.floor(i / 20) % 2
      let s = form
      for (let k = 0; k < 6; k++) s = paint(s, 50 + k * 10, 25 + k * 7, 6, 1, rec ? 40 : 120)
      sigs.push(s)
    }
    expect(chronicOutlines(sigs, times).every((m) => m === null)).toBe(true)
  })

  test('nothing to compare: no masks', () => {
    expect(chronicOutlines([], [])).toEqual([])
    expect(chronicOutlines([flat()], [0])).toEqual([null])
  })
})
