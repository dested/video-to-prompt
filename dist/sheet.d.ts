import { type FrameBox } from './types.js';
/**
 * Contact sheet layout and drawing, with no DOM: the browser draws on an
 * HTMLCanvasElement (grids.ts), the node entry on @napi-rs/canvas. Both hand
 * a 2D context and decoded images; the pixels come out the same.
 *
 * Sized to be read, not glanced at. The first version drew 480 px tiles into a
 * 1440 px sheet: cheap, and not one word of UI text survived it. A model like
 * Opus 5.5 takes images up to 2576 px on the long edge, and Claude Code shows
 * up to 2000 px wide, so sheets default to 2000 px: ~660 px tiles, where
 * headings, banners, buttons and the URL bar all read. Each tile carries its
 * frame number, its time and, for a state that didn't last, how long it was up;
 * the region that changed since the previous frame is outlined in magenta, a
 * colour UIs almost never use. The frames themselves are never drawn on.
 */
/** Default sheet width. Claude Code's image display limit; pass 2576 for API consumers. */
export declare const SHEET_WIDTH = 2000;
export declare const GRID_QUALITY = 0.85;
/**
 * The 2D context calls a sheet needs, as both the DOM's and @napi-rs/canvas's
 * contexts provide them. `I` is whatever the platform decodes an image to.
 */
export interface SheetContext<I> {
    fillStyle: unknown;
    strokeStyle: unknown;
    font: string;
    textBaseline: string;
    lineWidth: number;
    imageSmoothingQuality: string;
    fillRect(x: number, y: number, w: number, h: number): void;
    fillText(text: string, x: number, y: number): void;
    drawImage(image: I, dx: number, dy: number, dw: number, dh: number): void;
    save(): void;
    restore(): void;
    beginPath(): void;
    rect(x: number, y: number, w: number, h: number): void;
    clip(): void;
    strokeRect(x: number, y: number, w: number, h: number): void;
}
/** One tile of a sheet, its image already decoded. */
export interface SheetTile<I> {
    image: I;
    /** Tile caption, e.g. "03 · 0:05 · gone after 0.5 s". */
    label: string;
    /** What changed since the previous frame, outlined on the tile. */
    change?: FrameBox;
    /** `image` is the whole screen as it was; `overlay` (a detail) goes over `box` of it. */
    overlay?: {
        image: I;
        box: FrameBox;
    };
}
export interface SheetLayout {
    width: number;
    height: number;
    cols: number;
    tileW: number;
    tileH: number;
}
/** A sheet's size for `count` tiles of `aspect` (width ÷ height), at `width` px wide. */
export declare function sheetLayout(count: number, aspect: number, width?: number): SheetLayout;
/** Batches of nine in frame order: exactly how report.ts maps a frame to its sheet. */
export declare function sheetBatches<T>(frames: T[]): T[][];
/** Draw one sheet onto a context already sized to `layout`. */
export declare function drawSheet<I>(ctx: SheetContext<I>, tiles: SheetTile<I>[], layout: SheetLayout): void;
