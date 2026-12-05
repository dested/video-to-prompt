import { z } from 'zod';
/**
 * The one module that touches sherpa-onnx-node (an optional peer with no
 * type declarations): pyannote segmentation 3.0 finds who-spoke-when, WeSpeaker
 * embeddings cluster the turns into voices. CPU, on this machine, no network.
 */
export declare const diarizeJobSchema: z.ZodObject<{
    audio: z.ZodInstanceOf<Float32Array<ArrayBuffer>>;
    segmentation: z.ZodString;
    embedding: z.ZodString;
    threads: z.ZodNumber;
    numSpeakers: z.ZodOptional<z.ZodNumber>;
    threshold: z.ZodOptional<z.ZodNumber>;
}, z.core.$strip>;
export type DiarizeJob = z.infer<typeof diarizeJobSchema>;
/** One stretch of one voice, seconds on the take's clock. Speaker ids are raw (0-based, unranked). */
export interface Turn {
    start: number;
    end: number;
    speaker: number;
}
export declare const DIARIZER_HINT = "install sherpa-onnx-node next to this package (`bun add sherpa-onnx-node`), or run with --no-speakers";
/**
 * Clustering threshold (cosine distance) for WeSpeaker ResNet34-LM: at 0.5 a
 * two-person test clip came out as three voices, at 0.7 as one; 0.6 found two.
 */
export declare const DIARIZE_THRESHOLD = 0.6;
/**
 * Segmentation window step, as a fraction of its 10 s window. pyannote's own
 * 0.1 ran ~8x realtime on 16 cores; 0.25 runs ~20x (an hour in about three
 * minutes, beside the GPU) and told the same two voices apart.
 */
export declare const DIARIZE_WINDOW_SHIFT = 0.25;
/** Resolves when sherpa-onnx-node loads (for `vtp doctor`). */
export declare function diarizerReady(): Promise<void>;
export declare function runDiarizer(input: unknown): Promise<Turn[]>;
/**
 * One WeSpeaker embedding (unit length) per clip of 16 kHz audio: a voice's
 * fingerprint, for telling whether two voices heard in different files are
 * the same person. In this thread: ~60 ms per 3 s on the CPU.
 */
export declare function voiceEmbeddings(model: string, clips: Float32Array[]): Promise<Float32Array[]>;
