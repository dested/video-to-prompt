import { z } from 'zod';
import type { Recording, Session } from '../types.js';
import { type DistillFilesOptions } from './distill.js';
/**
 * A recording that arrives in pieces (a recorder writing three-minute files
 * while it records) is worked on piece by piece as each one closes: `warmPiece`
 * does everything a piece needs (its transcript, its keyframes, a voiceprint
 * of every voice in it) and keeps the result here, so the run at the end
 * (`distillContinuous`) only lays the pieces end to end.
 *
 * The piece cache is a folder per piece and settings: `recording.json` (the
 * format's own take, read back with readRecordingJson), `frames/`, and
 * `piece.json` (what only the joining needs: voices, voiceprints, cost).
 */
export declare const PIECE_FORMAT = "vtp-piece/1";
/** What a piece needs to be heard and seen the same way the final run will. */
export type PieceOptions = Pick<DistillFilesOptions, 'transcribe' | 'frames' | 'offline' | 'transcriber' | 'deepgram' | 'channels' | 'cache' | 'crop' | 'signal' | 'onProgress'>;
declare const voiceSchema: z.ZodObject<{
    id: z.ZodNumber;
    channel: z.ZodOptional<z.ZodNumber>;
    name: z.ZodOptional<z.ZodString>;
    talkMs: z.ZodNumber;
    print: z.ZodOptional<z.ZodArray<z.ZodNumber>>;
}, z.core.$strip>;
export type PieceVoice = z.infer<typeof voiceSchema>;
declare const recordSchema: z.ZodObject<{
    format: z.ZodLiteral<"vtp-piece/1">;
    key: z.ZodString;
    source: z.ZodString;
    durationMs: z.ZodNumber;
    hasVideo: z.ZodBoolean;
    voices: z.ZodArray<z.ZodObject<{
        id: z.ZodNumber;
        channel: z.ZodOptional<z.ZodNumber>;
        name: z.ZodOptional<z.ZodString>;
        talkMs: z.ZodNumber;
        print: z.ZodOptional<z.ZodArray<z.ZodNumber>>;
    }, z.core.$strip>>;
    prints: z.ZodEnum<{
        none: "none";
        made: "made";
        unavailable: "unavailable";
    }>;
    billedMs: z.ZodNumber;
    fromTranscriptCache: z.ZodBoolean;
    bleedWords: z.ZodOptional<z.ZodNumber>;
    requestId: z.ZodOptional<z.ZodString>;
    wallMs: z.ZodNumber;
    madeAt: z.ZodNumber;
}, z.core.$strip>;
export type PieceRecord = z.infer<typeof recordSchema>;
export interface Piece {
    /** The cache folder holding recording.json, frames/ and piece.json. */
    dir: string;
    record: PieceRecord;
    session: Session;
    take: Recording;
    /** True when this call found it already done. */
    cached: boolean;
}
/** sha256 of a file's size and a megabyte from its start, middle and end: who it is without reading all of it. */
export declare function quickHash(path: string): string;
/** Everything that changes what a piece's work produces. */
export declare function pieceSettings(opts: PieceOptions): string;
export declare function piecesDir(env?: NodeJS.ProcessEnv): string;
/** The piece's work, from the cache when it's been done with these settings, else done now and kept. */
export declare function processPiece(path: string, opts: PieceOptions): Promise<Piece>;
export interface WarmResult {
    ok: true;
    piece: string;
    /** The piece cache entry's key. */
    key: string;
    /** It was already warm (nothing done this time). */
    already: boolean;
    durationMs: number;
    lines: number;
    frames: number;
    speakers: number;
    /** Deepgram audio billed by this call, minutes. */
    billedMinutes: number;
    /** Voices fingerprinted for matching across pieces: made, unavailable (no model), none (no unnamed voices). */
    prints: PieceRecord['prints'];
    wallMs: number;
}
/** Do a piece's work now so the final run doesn't have to. Idempotent. */
export declare function warmPiece(path: string, opts: PieceOptions): Promise<WarmResult>;
export {};
