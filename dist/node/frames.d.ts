import { Selector, type NarrationWindow, type Pick } from '../select.js';
import type { RecordingFrame } from '../types.js';
import { type NodeProbe, type PassOptions, type SignatureStream } from './ffmpeg.js';
/**
 * Keyframes off the DOM: the Selector replayed over pass one's signatures,
 * with candidate numbers standing in for the pixels the browser holds in its
 * slots, then pass two decoding only the candidates that were kept. Same rule,
 * same picks, same numbering as `extractFrames`.
 */
/** A kept pick and the candidate its pixels come from. */
interface Job {
    n: number;
    /** The detail as it stood when kept: the browser encodes at that moment too. */
    detail?: Pick['detail'];
}
export interface Replayed {
    selector: Selector;
    jobs: Map<number, Job>;
    sampled: number;
}
/** Run the Selector over every candidate; say which candidate each keyframe is cut from. */
export declare function replaySelector(stream: SignatureStream, durationMs: number, narration?: NarrationWindow[], opts?: {
    outlines?: boolean;
}): Replayed;
export interface NodeExtracted {
    frames: RecordingFrame[];
    blobs: Map<number, Blob>;
    sampled: number;
    engine: string;
    stepMs: number;
}
/** Pass two and the encode: the kept candidates at full size, cut and numbered as recording.json says them. */
export declare function extractFromSignatures(path: string, probe: NodeProbe, stream: SignatureStream, narration: NarrationWindow[], opts?: PassOptions): Promise<NodeExtracted>;
export {};
