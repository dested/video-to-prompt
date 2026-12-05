import { type Signature } from '../signature.js';
import type { FrameBox } from '../types.js';
import type { RgbaFrame } from './canvas.js';
/** `ffmpeg -version`'s first line, or a MissingDependencyError. */
export declare function ffmpegVersion(tool?: 'ffmpeg' | 'ffprobe'): Promise<string>;
export interface NodeProbe {
    durationMs: number;
    hasVideo: boolean;
    hasAudio: boolean;
    /** Display size (rotation applied); 0 without a picture. */
    width: number;
    height: number;
    videoCodec?: string;
    audioCodec?: string;
    /** The first audio stream's channel count (1.7+); 0 without audio. */
    audioChannels: number;
}
export declare function probeFile(path: string, signal?: AbortSignal): Promise<NodeProbe>;
/** 16 kHz mono Float32, as the browser's decodeMono hands it over. Null: no audio, or silence. */
export declare function decodeAudioFile(path: string, durationMs: number, signal?: AbortSignal): Promise<Float32Array | null>;
/**
 * 16 kHz Float32, each channel of the first audio stream on its own (1.7+).
 * Null when no channel rises above silence.
 */
export declare function decodeAudioChannels(path: string, durationMs: number, count: number, signal?: AbortSignal): Promise<Float32Array[] | null>;
/**
 * 16 kHz PCM → FLAC: lossless, about half the size of the WAV. With
 * `channels`, those are interleaved into one multichannel file and `audio` is
 * ignored.
 */
export declare function encodeFlac(audio: Float32Array, signal?: AbortSignal, channels?: Float32Array[]): Promise<Buffer>;
/** The two grids of every candidate, in order, plus how they were taken. */
export interface SignatureStream {
    stepMs: number;
    /** Candidate times, as the browser's candidateTimes gives them. */
    times: number[];
    sigs: Signature[];
    vsigs: Signature[];
    /** The picture's size as read (crop applied). */
    width: number;
    height: number;
}
export interface PassOptions {
    crop?: FrameBox;
    signal?: AbortSignal;
    /** Candidates read so far, of `total`. */
    onProgress?: (done: number, total: number) => void;
}
/** Pass one: both signature grids of every candidate. */
export declare function readSignatures(path: string, probe: NodeProbe, opts?: PassOptions): Promise<SignatureStream>;
/**
 * Pass two: candidates `ns` (ascending, unique) at the size they are held,
 * each handed to `onFrame` before the next is read.
 */
export declare function readCandidates(path: string, probe: NodeProbe, stepMs: number, ns: number[], onFrame: (n: number, frame: RgbaFrame) => Promise<void>, opts?: PassOptions): Promise<void>;
/**
 * Files recorded as consecutive pieces of one recording, joined into one
 * without re-encoding (ffmpeg's concat demuxer, stream copy). `list` is where
 * the playlist goes; it's removed after.
 */
export declare function concatMedia(paths: string[], dest: string, list: string, signal?: AbortSignal): Promise<void>;
