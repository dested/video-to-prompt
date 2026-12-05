import type { Pick } from '../select.js';
import { type Signature } from '../signature.js';
import type { GridFrame, GridOptions } from '../grids.js';
/** Resolves when @napi-rs/canvas loads; rejects with a MissingDependencyError saying how to install it. */
export declare function canvasReady(): Promise<void>;
/** A frame held at full size: RGBA, as ffmpeg handed it over. */
export interface RgbaFrame {
    width: number;
    height: number;
    data: Uint8Array;
}
/** Cuts and encodes keyframes from held frames, as the browser's Keeper does. */
export declare class NodeKeeper {
    private readonly cv;
    private constructor();
    static create(): Promise<NodeKeeper>;
    /** The JPEG for `pick` (the whole screen or its detail region) out of `frame`. */
    encode(pick: {
        detail?: Pick['detail'];
    }, frame: RgbaFrame): Promise<Uint8Array>;
}
/** Contact sheets from keyframe JPEGs, nine per sheet: grids.ts's sheets, drawn by Skia. */
export declare function makeGridsNode(frames: GridFrame[], opts?: GridOptions): Promise<Blob[]>;
/** A keyframe JPEG read back to the Selector's luma grid, to compare two keyframes cut from different files (1.7+). */
export declare function jpegSignature(jpeg: Uint8Array): Promise<Signature>;
