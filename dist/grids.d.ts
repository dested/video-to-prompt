import { SHEET_WIDTH } from './sheet.js';
import type { FrameBox } from './types.js';
/**
 * Contact sheets in the browser. A model reading consecutive frames side by
 * side in one image follows motion and progression far better than the same
 * frames one at a time, at a fraction of the tokens, which is why the report
 * offers them. Layout and drawing live in sheet.ts, shared with the node
 * entry; this file decodes the frames and encodes the sheets.
 */
export { SHEET_WIDTH };
export interface GridFrame {
    blob: Blob;
    /** Tile caption, e.g. "03 · 0:05 · up 0.5 s". */
    label: string;
    /** What changed since the previous frame, outlined on the tile. */
    change?: FrameBox;
    /** `blob` is a detail: the tile shows `base` with it laid over `box`, the whole screen as it was. */
    detail?: {
        base: Blob;
        box: FrameBox;
    };
}
export interface GridOptions {
    /** Sheet width in px. Default SHEET_WIDTH. */
    width?: number;
}
/** Contact sheets of consecutive keyframes, nine per sheet. */
export declare function makeGrids(frames: GridFrame[], opts?: GridOptions): Promise<Blob[]>;
