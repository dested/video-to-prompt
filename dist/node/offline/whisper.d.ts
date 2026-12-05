import { z } from 'zod';
import type { DeepgramWord } from '../../deepgram.js';
declare const whisperSegment: z.ZodObject<{
    id: z.ZodOptional<z.ZodNumber>;
    text: z.ZodString;
    start: z.ZodOptional<z.ZodNumber>;
    end: z.ZodOptional<z.ZodNumber>;
    words: z.ZodOptional<z.ZodArray<z.ZodObject<{
        word: z.ZodString;
        start: z.ZodOptional<z.ZodNumber>;
        end: z.ZodOptional<z.ZodNumber>;
        probability: z.ZodOptional<z.ZodNumber>;
    }, z.core.$strip>>>;
    avg_logprob: z.ZodOptional<z.ZodNumber>;
    no_speech_prob: z.ZodOptional<z.ZodNumber>;
}, z.core.$strip>;
export declare const whisperResponseSchema: z.ZodObject<{
    language: z.ZodOptional<z.ZodString>;
    duration: z.ZodOptional<z.ZodNumber>;
    text: z.ZodOptional<z.ZodString>;
    segments: z.ZodDefault<z.ZodArray<z.ZodObject<{
        id: z.ZodOptional<z.ZodNumber>;
        text: z.ZodString;
        start: z.ZodOptional<z.ZodNumber>;
        end: z.ZodOptional<z.ZodNumber>;
        words: z.ZodOptional<z.ZodArray<z.ZodObject<{
            word: z.ZodString;
            start: z.ZodOptional<z.ZodNumber>;
            end: z.ZodOptional<z.ZodNumber>;
            probability: z.ZodOptional<z.ZodNumber>;
        }, z.core.$strip>>>;
        avg_logprob: z.ZodOptional<z.ZodNumber>;
        no_speech_prob: z.ZodOptional<z.ZodNumber>;
    }, z.core.$strip>>>;
}, z.core.$strip>;
export type WhisperResponse = z.infer<typeof whisperResponseSchema>;
export type WhisperSegment = z.infer<typeof whisperSegment>;
/**
 * The same text three or more times running is the decoder stuck in a loop
 * (Whisper's best-known failure on long, messy audio): keep the first.
 */
export declare function dropLoops(segments: WhisperSegment[]): WhisperSegment[];
/**
 * Segments into words with times (seconds, on the take's clock once
 * `offsetSec` is added). The server reports sub-word tokens; a token that
 * starts with a space starts a word, anything else (a suffix, a comma) joins
 * the word before it. Token times outside their segment are pulled inside it;
 * a segment with no usable token times spreads its words over its span.
 */
export declare function wordsFromWhisper(res: WhisperResponse, offsetSec?: number): DeepgramWord[];
/** A chunk is about this long; an hour-long stream becomes six requests, each a progress step. */
export declare const CHUNK_SEC = 600;
/**
 * Where to cut a long take: near every CHUNK_SEC, at the quietest second
 * within ±SEARCH_SEC, so a cut lands between words rather than through one.
 * Returns sample offsets, starting with 0 and ending with the length.
 */
export declare function chunkBounds(audio: Float32Array, sampleRate?: number, chunkSec?: number): number[];
export interface WhisperEngineOptions {
    /** The whisper-server binary. */
    server: string;
    /** A ggml model file. */
    model: string;
    /** Silero VAD model; strongly advised (Whisper invents words over music and silence without it). */
    vad?: string;
    /** CPU threads for what runs off the GPU. Default: half the cores, at most 8. */
    threads?: number;
    /** Beam width. Default 5 (as OpenAI's reference decoder): slower than greedy, fewer wrong words. */
    beamSize?: number;
    /** Called with each line the server writes to stderr (model load, CUDA device…). */
    onLog?: (line: string) => void;
    signal?: AbortSignal;
    /** How long the model may take to load. Default 180 s. */
    loadTimeoutMs?: number;
}
export interface WhisperRequest {
    /** 'auto' or a Whisper language code ('en', 'es'…). */
    language: string;
    /** Initial prompt: names and jargon to spell right. */
    prompt?: string;
    signal?: AbortSignal;
}
export declare const ENGINE_HINT = "run `vtp offline setup` (builds whisper.cpp with CUDA and downloads the model), then `vtp doctor --offline`";
export declare class WhisperEngine {
    private readonly child;
    readonly url: string;
    readonly onGpu: () => boolean;
    /** Lines the server wrote while loading: the CUDA device, the model's size, any error. */
    readonly log: string[];
    private exited;
    private constructor();
    static start(opts: WhisperEngineOptions): Promise<WhisperEngine>;
    private static launch;
    /** The server process is still running. */
    get alive(): boolean;
    private tail;
    private waitReady;
    /** One take (or one chunk of one) through the model. */
    transcribe(audio: Float32Array, req: WhisperRequest): Promise<WhisperResponse>;
    close(): Promise<void>;
}
export {};
