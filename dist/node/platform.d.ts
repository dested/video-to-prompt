import type { MediaPlatform } from '../distill.js';
import type { FrameBox } from '../types.js';
import { type NodeProbe } from './ffmpeg.js';
/**
 * `distill`'s media stages on ffmpeg and Skia, for a file on disk. The words
 * and the picture overlap here (the browser can't afford to): the signature
 * pass starts the moment a clip is probed and runs while the audio is decoded
 * and transcribed, and the Selector replays it once the lines are known.
 */
/** One recording on disk. */
export interface NodeClip {
    path: string;
    /** Only this part of the picture (fractions of the frame). */
    crop?: FrameBox;
}
/** What the platform is busy with, for a progress line. */
export type NodeActivity = {
    kind: 'probed';
    path: string;
    probe: NodeProbe;
} | {
    kind: 'signatures';
    path: string;
    done: number;
    total: number;
} | {
    kind: 'keyframes';
    path: string;
    done: number;
    total: number;
} | {
    kind: 'hashed';
    path: string;
};
export interface NodePlatformOptions {
    /** Read the picture at all. Default true; false for words only. */
    frames?: boolean;
    /** Start hashing the file (the transcript cache's key) as soon as it's probed. Default false. */
    prefetchHash?: boolean;
    onActivity?: (a: NodeActivity) => void;
    signal?: AbortSignal;
}
export declare function mimeFor(path: string): string;
export declare function nodePlatform(opts?: NodePlatformOptions): MediaPlatform<NodeClip>;
/**
 * When a file's name says it was recorded, local time: "2026-11-20 12.06",
 * OBS's "2026-11-20 12-06-33", macOS's "Screen Recording 2026-11-20 at
 * 12.06.33". Undefined when the name says nothing plausible.
 */
export declare function timeInName(name: string): number | undefined;
/** sha256 of the file's bytes: the transcript cache's key, whatever the file is called. */
export declare function hashFile(path: string, signal?: AbortSignal): Promise<string>;
