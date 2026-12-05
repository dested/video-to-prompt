import type { Recording, RecordingFrame, TranscriptSegment } from '../types.js';
import { type DistillFilesOptions, type DistillFilesResult } from './distill.js';
import { type PieceVoice } from './pieces.js';
/**
 * Pieces of one recording, laid end to end as one take: one clock, one
 * transcript, one set of keyframes, one cast of voices. Each piece's own work
 * comes from the piece cache (`warmPiece`), so a warmed hour joins in seconds.
 *
 * Keyframes are chosen per piece (the Selector starts afresh at each piece's
 * first frame); a piece's opening frame that shows what the previous piece
 * ended on is dropped. Named voices (a `--channels` name) are the same person
 * in every piece; the diarizer's voices, numbered per piece, are matched
 * across pieces by voiceprint.
 */
/** Cosine similarity a voice must reach to be the same person as one heard in an earlier piece. */
export declare const LINK_SIMILARITY = 0.5;
/** …and a voice with little speech (a noisier print). */
export declare const LINK_SIMILARITY_SHORT = 0.35;
/** One voice of one piece, as the linker sees it. */
export interface VoiceRef {
    piece: number;
    id: number;
    talkMs: number;
    name?: string;
    channel?: number;
    print?: number[];
}
export interface LinkedVoices {
    /** `${piece}:${id}` → the id the joined take's lines carry. */
    ids: Map<string, number>;
    /** Names of the joined take's voices. */
    names: Map<number, string>;
    /** Unnamed voices that had no voiceprint, so stand alone. */
    unprinted: number;
}
/**
 * One cast for the whole recording. Named voices join by name and come
 * first (by channel). Unnamed ones are taken piece by piece: each pairs with
 * the earlier voice its print is most like, best pairs first, one pair per
 * voice in a piece (the diarizer said they differ), above LINK_SIMILARITY;
 * the rest are new voices. Then ranked by talk time. Pure.
 */
export declare function linkVoices(voices: VoiceRef[]): LinkedVoices;
/** What the joining needs of each piece. */
export interface MergeInput {
    durationMs: number;
    take: Recording;
    voices: PieceVoice[];
}
export interface Merged {
    transcript: TranscriptSegment[];
    frames: RecordingFrame[];
    /** For each joined frame (by index), the piece and file it's copied from. */
    sources: Map<number, {
        piece: number;
        file: string;
    }>;
    /** Each piece's start on the joined clock. */
    offsets: number[];
    durationMs: number;
    linked: LinkedVoices;
}
/**
 * The pieces' takes as one: times moved onto one clock, frames renumbered
 * (`dropFirst[k]`: piece k's first frame repeats what piece k-1 ended on),
 * voices linked, and a line cut by a piece boundary joined again. Pure.
 */
export declare function mergePieces(pieces: MergeInput[], dropFirst?: boolean[]): Merged;
/** A piece's file name without the piece number: "standup.p001.mkv" → "standup". */
export declare function pieceStem(path: string): string;
export interface PieceSummary {
    source: string;
    durationMs: number;
    /** Its work was already done (warmed, or a run before). */
    warm: boolean;
    /** Deepgram audio this run paid for it, ms. */
    billedMs: number;
}
/** Pieces of one recording in, one folder out: the same result as `distillFiles`, with one take. */
export declare function distillContinuous(paths: string[], opts: DistillFilesOptions): Promise<DistillFilesResult & {
    pieces: PieceSummary[];
}>;
