import { toJpeg } from './media.js';
import { drawSheet, GRID_QUALITY, sheetBatches, sheetLayout, SHEET_WIDTH } from './sheet.js';
/**
 * Contact sheets in the browser. A model reading consecutive frames side by
 * side in one image follows motion and progression far better than the same
 * frames one at a time, at a fraction of the tokens, which is why the report
 * offers them. Layout and drawing live in sheet.ts, shared with the node
 * entry; this file decodes the frames and encodes the sheets.
 */
export { SHEET_WIDTH };
/** Contact sheets of consecutive keyframes, nine per sheet. */
export async function makeGrids(frames, opts = {}) {
    if (!frames.length)
        return [];
    const sheets = [];
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx)
        return [];
    for (const batch of sheetBatches(frames)) {
        const bitmaps = await Promise.all(batch.map((f) => createImageBitmap(f.detail?.base ?? f.blob)));
        const overlays = await Promise.all(batch.map((f) => (f.detail ? createImageBitmap(f.blob) : Promise.resolve(null))));
        try {
            // One tile shape per sheet, from its first frame, so the grid stays a grid.
            const first = bitmaps[0];
            if (!first)
                continue;
            const layout = sheetLayout(batch.length, first.width / first.height, opts.width);
            canvas.width = layout.width;
            canvas.height = layout.height;
            drawSheet(ctx, batch.map((frame, i) => {
                const overlay = overlays[i];
                const box = frame.detail?.box;
                return {
                    image: bitmaps[i] ?? first,
                    label: frame.label,
                    ...(frame.change ? { change: frame.change } : {}),
                    ...(overlay && box ? { overlay: { image: overlay, box } } : {}),
                };
            }), layout);
            sheets.push(await toJpeg(canvas, GRID_QUALITY));
        }
        finally {
            bitmaps.forEach((b) => b.close());
            overlays.forEach((b) => b?.close());
        }
    }
    return sheets;
}
