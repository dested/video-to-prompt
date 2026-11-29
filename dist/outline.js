import { diffSignatures } from './signature.js';
/**
 * Outlines that keep coming and going: a call app's active-speaker border
 * (Zoom's green, Meet's blue, Teams' purple) lights a tile every time someone
 * starts talking. Each flip is a thin rectangle of changed cells, large enough
 * to count as a change, and in a conversation it flips every few seconds, so
 * every line said made a keyframe of the same faces.
 *
 * Found offline, over the whole take, which only a caller holding every
 * signature can do (the node entry). Pure. A step's change region is an
 * outline when it is wide and tall but hollow; a cell is chronic when it was
 * part of OUTLINE_REPEATS outline flips within WINDOW_MS either side. The
 * Selector leaves chronic cells out at that step (`push`'s `hint.ignore`).
 * A focus ring is too small to be an outline here, and a ring that appears
 * once (a dialog's border) never repeats.
 */
/** An outline region is at least this many cells across and tall… */
const MIN_W = 8;
const MIN_H = 6;
/** …and its changed cells cover at most this share of its box… */
const MAX_FILL = 0.3;
/** …and nearly all of them lie on the box's edge: a frame, not values changing inside a form. */
const MIN_EDGE_SHARE = 0.85;
/** Changed cells this close (Chebyshev) are one region, as in signature.ts. */
const REGION_GAP = 2;
/** A step this much of which changed is a page change, not a flip. */
const MAX_STEP_FRACTION = 0.25;
/** Flips a cell takes part in before it counts as chronic… */
const OUTLINE_REPEATS = 3;
/** …within this long either side of a step. */
const WINDOW_MS = 120000;
/** Chronic cells are grown by this many cells each way. */
const GROW = 1;
/** The cells of every changed region in `mask` that is an outline: wide, tall, hollow, all edge. */
function outlineCells(mask, cols, rows) {
    const seen = new Uint8Array(mask.length);
    const out = [];
    const stack = [];
    for (let start = 0; start < mask.length; start++) {
        if (!mask[start] || seen[start])
            continue;
        seen[start] = 1;
        stack.push(start);
        const members = [];
        let x0 = cols;
        let y0 = rows;
        let x1 = -1;
        let y1 = -1;
        while (stack.length) {
            const c = stack.pop() ?? 0;
            members.push(c);
            const x = c % cols;
            const y = (c - x) / cols;
            if (x < x0)
                x0 = x;
            if (x > x1)
                x1 = x;
            if (y < y0)
                y0 = y;
            if (y > y1)
                y1 = y;
            for (let ny = Math.max(0, y - REGION_GAP); ny <= Math.min(rows - 1, y + REGION_GAP); ny++) {
                for (let nx = Math.max(0, x - REGION_GAP); nx <= Math.min(cols - 1, x + REGION_GAP); nx++) {
                    const j = ny * cols + nx;
                    if (mask[j] && !seen[j]) {
                        seen[j] = 1;
                        stack.push(j);
                    }
                }
            }
        }
        const w = x1 - x0 + 1;
        const h = y1 - y0 + 1;
        if (w < MIN_W || h < MIN_H || members.length > MAX_FILL * w * h)
            continue;
        let edge = 0;
        for (const c of members) {
            const x = c % cols;
            const y = (c - x) / cols;
            if (x - x0 <= 1 || x1 - x <= 1 || y - y0 <= 1 || y1 - y <= 1)
                edge++;
        }
        if (edge >= MIN_EDGE_SHARE * members.length)
            out.push(...members);
    }
    return out;
}
/**
 * Per candidate, the cells to leave out (null when none). `times` are the
 * candidates' times, ascending, one per signature.
 */
export function chronicOutlines(sigs, times) {
    const n = Math.min(sigs.length, times.length);
    const first = sigs[0];
    if (!first || n < 2)
        return new Array(n).fill(null);
    const cells = first.cols * first.rows;
    // Steps at which each cell was part of an outline flip, sparse.
    const flips = [];
    const mask = new Uint8Array(cells);
    for (let i = 1; i < n; i++) {
        const a = sigs[i - 1];
        const b = sigs[i];
        if (!a || !b || a.cols !== b.cols || a.rows !== b.rows)
            continue;
        const d = diffSignatures(a, b, { mask });
        if (!d.changed || d.fraction > MAX_STEP_FRACTION)
            continue;
        // Only a step with a large hollow region can hold an outline; most steps stop here.
        if (!d.regions.some((r) => r.w >= MIN_W && r.h >= MIN_H && r.cells <= MAX_FILL * r.w * r.h))
            continue;
        const hit = outlineCells(mask, first.cols, first.rows);
        if (hit.length)
            flips[i] = hit;
    }
    // Slide a window of ±WINDOW_MS over the steps, counting each cell's flips inside it.
    const count = new Uint16Array(cells);
    const out = new Array(n).fill(null);
    let lo = 0;
    let hi = 0;
    let chronic = 0;
    let dirty = false;
    const add = (step, by) => {
        for (const c of flips[step] ?? []) {
            const before = count[c] ?? 0;
            const after = before + by;
            count[c] = after;
            if (before < OUTLINE_REPEATS !== after < OUTLINE_REPEATS) {
                chronic += after >= OUTLINE_REPEATS ? 1 : -1;
                dirty = true;
            }
        }
    };
    // Steps share one mask until the chronic set changes: a long call holds a handful, not one per step.
    let current = null;
    for (let i = 0; i < n; i++) {
        const t = times[i] ?? 0;
        while (hi < n && (times[hi] ?? 0) <= t + WINDOW_MS)
            add(hi++, 1);
        while (lo < n && (times[lo] ?? 0) < t - WINDOW_MS)
            add(lo++, -1);
        if (dirty) {
            dirty = false;
            current = null;
            if (chronic) {
                // Grown a cell each way: a border's corner and its anti-aliased edge flip with it.
                current = new Uint8Array(cells);
                const { cols, rows } = first;
                for (let c = 0; c < cells; c++) {
                    if ((count[c] ?? 0) < OUTLINE_REPEATS)
                        continue;
                    const x = c % cols;
                    const y = (c - x) / cols;
                    for (let yy = Math.max(0, y - GROW); yy <= Math.min(rows - 1, y + GROW); yy++)
                        for (let xx = Math.max(0, x - GROW); xx <= Math.min(cols - 1, x + GROW); xx++)
                            current[yy * cols + xx] = 1;
                }
            }
        }
        out[i] = current;
    }
    return out;
}
