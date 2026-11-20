import { toRecordingFrame } from '../keeper.js'
import { chronicOutlines } from '../outline.js'
import {
  Selector,
  type NarrationWindow,
  type Pick,
  type SelectAction,
  type Slot,
} from '../select.js'
import type { RecordingFrame } from '../types.js'
import { blobOf } from './bytes.js'
import { NodeKeeper } from './canvas.js'
import { readCandidates, type NodeProbe, type PassOptions, type SignatureStream } from './ffmpeg.js'

/**
 * Keyframes off the DOM: the Selector replayed over pass one's signatures,
 * with candidate numbers standing in for the pixels the browser holds in its
 * slots, then pass two decoding only the candidates that were kept. Same rule,
 * same picks, same numbering as `extractFrames`.
 */

/** A kept pick and the candidate its pixels come from. */
interface Job {
  n: number
  /** The detail as it stood when kept: the browser encodes at that moment too. */
  detail?: Pick['detail']
}

export interface Replayed {
  selector: Selector
  jobs: Map<number, Job>
  sampled: number
}

/** Run the Selector over every candidate; say which candidate each keyframe is cut from. */
export function replaySelector(
  stream: SignatureStream,
  durationMs: number,
  narration: NarrationWindow[] = [],
  opts: { outlines?: boolean } = {}
): Replayed {
  const selector = new Selector({ durationMs, narration })
  const slots: Record<Slot, number> = { pending: -1, anchor: -1, parked: -1 }
  const jobs = new Map<number, Job>()
  const count = Math.min(stream.sigs.length, stream.vsigs.length)
  const at = new Map<number, number>()

  const apply = (actions: SelectAction[], n: number | null) => {
    for (const action of actions) {
      if (action.kind === 'hold') {
        if (n !== null) slots[action.slot] = n
      } else if (action.kind === 'keep') {
        const from = action.from === 'current' ? n : slots[action.from]
        if (from === null || from < 0) continue
        jobs.set(action.pick.id, job(from, action.pick))
      } else if (action.kind === 'drop') {
        jobs.delete(action.id)
      } else {
        const from = at.get(action.t)
        if (from !== undefined) jobs.set(action.pick.id, job(from, action.pick))
      }
    }
  }

  // Knowledge only the whole take has: outlines that keep flipping (a call's speaker border).
  const ignore =
    (opts.outlines ?? true)
      ? chronicOutlines(stream.sigs.slice(0, count), stream.times.slice(0, count))
      : []
  let sampled = 0
  for (const [i, t] of stream.times.entries()) {
    // The browser's last time sits just before the end, past the last regular step: the last frame read.
    const n = Math.min(i, count - 1)
    const sig = stream.sigs[n]
    const vsig = stream.vsigs[n]
    if (!sig || !vsig) break
    at.set(t, n)
    sampled++
    apply(selector.push(t, sig, vsig, { ignore: ignore[n] ?? null }), n)
  }
  apply(selector.finish(), null)
  return { selector, jobs, sampled }
}

function job(n: number, pick: Pick): Job {
  return pick.detail ? { n, detail: { of: pick.detail.of, box: { ...pick.detail.box } } } : { n }
}

export interface NodeExtracted {
  frames: RecordingFrame[]
  blobs: Map<number, Blob>
  sampled: number
  engine: string
  stepMs: number
}

/** Pass two and the encode: the kept candidates at full size, cut and numbered as recording.json says them. */
export async function extractFromSignatures(
  path: string,
  probe: NodeProbe,
  stream: SignatureStream,
  narration: NarrationWindow[],
  opts: PassOptions = {}
): Promise<NodeExtracted> {
  const { selector, jobs, sampled } = replaySelector(stream, probe.durationMs, narration)
  const byN = new Map<number, number[]>()
  for (const [id, j] of jobs) byN.set(j.n, [...(byN.get(j.n) ?? []), id])

  const keeper = await NodeKeeper.create()
  const byId = new Map<number, Blob>()
  await readCandidates(
    path,
    probe,
    stream.stepMs,
    [...byN.keys()],
    async (n, frame) => {
      for (const id of byN.get(n) ?? []) {
        const j = jobs.get(id)
        if (!j) continue
        byId.set(id, blobOf(await keeper.encode(j, frame), 'image/jpeg'))
      }
    },
    opts
  )

  const frames: RecordingFrame[] = []
  const blobs = new Map<number, Blob>()
  const indexOf = new Map<number, number>()
  for (const pick of selector.picks()) {
    const blob = byId.get(pick.id)
    if (!blob) continue
    const index = frames.length + 1
    blobs.set(index, blob)
    indexOf.set(pick.id, index)
    frames.push(toRecordingFrame(pick, index, indexOf))
  }
  return { frames, blobs, sampled, engine: 'ffmpeg', stepMs: stream.stepMs }
}
