import { z } from 'zod';
import { linesFromWords } from '../../deepgram.js';
import type { Transcriber } from '../../distill.js';
import { type OfflinePaths, type WhisperModel } from './catalog.js';
/**
 * The offline `Transcriber`: whisper.cpp on this machine's GPU for the words,
 * a local diarizer on its CPU for the voices, both at once, and the answer
 * cached by content hash like Deepgram's. One instance serves a whole batch:
 * the engine starts on the first take that needs it and stays loaded until
 * `close()`.
 */
export declare const LOCAL_TRANSCRIBER_ID = "whisper.cpp";
/** Said in the report when no diarizer ran. */
export declare const NOT_SEPARATED = "speakers not separated (offline)";
export interface LocalTranscriberOptions {
    /** Default large-v3. */
    model?: WhisperModel;
    /** 'auto' (default) or a language code; BCP-47 regions are dropped (en-US → en), 'multi' means auto. */
    language?: string;
    /** Names and jargon, passed to Whisper as its initial prompt and used to fix casing. */
    terms?: string[];
    /** Tell voices apart with the local diarizer. Default true. */
    speakers?: boolean;
    /** Reuse an earlier answer for the same file and settings. Default true. */
    cache?: boolean;
    paths?: OfflinePaths;
    /** Beam width (default 5). */
    beamSize?: number;
    /** Engine stderr lines (model load, CUDA). */
    onLog?: (line: string) => void;
    /** The engine started (once per batch), with whether it found the GPU. */
    onEngine?: (info: {
        model: WhisperModel;
        gpu: boolean;
        loadMs: number;
    }) => void;
}
export interface LocalHeardInfo {
    fromCache: boolean;
    /** The language Whisper heard (its full name, "english"), per chunk where it changed. */
    languages: string[];
    speakersSeparated: boolean;
}
export interface LocalTranscriber extends Transcriber {
    /** What the last run of each clip found, by clip index. */
    heard(clipIndex: number): LocalHeardInfo | undefined;
    /** Stop the engine. Safe to call more than once, and when it never started. */
    close(): Promise<void>;
}
/** What the cache keeps: the engine's raw answers and the diarizer's turns, so better mapping applies later. */
declare const cachedSchema: z.ZodObject<{
    chunks: z.ZodArray<z.ZodObject<{
        offsetSec: z.ZodNumber;
        raw: z.ZodObject<{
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
    }, z.core.$strip>>;
    turns: z.ZodNullable<z.ZodArray<z.ZodObject<{
        start: z.ZodNumber;
        end: z.ZodNumber;
        speaker: z.ZodNumber;
    }, z.core.$strip>>>;
}, z.core.$strip>;
type Cached = z.infer<typeof cachedSchema>;
/** BCP-47 down to what Whisper takes. */
export declare function whisperLanguage(tag: string | undefined): string;
/** Whisper's initial prompt from the caller's terms: a short glossary, within its 224-token window. */
export declare function promptFromTerms(terms: string[] | undefined): string | undefined;
/** The words and voices of a take, from the engine's chunks and the diarizer's turns. Pure. */
export declare function heardFromCached(cached: Cached, opts?: {
    terms?: string[];
}): {
    segments: ReturnType<typeof linesFromWords>;
    languages: string[];
};
export declare function localTranscriber(opts?: LocalTranscriberOptions): LocalTranscriber;
export {};
