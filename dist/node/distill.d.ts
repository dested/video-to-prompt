import { type DeepgramOptions } from '../deepgram.js';
import { type Transcriber } from '../distill.js';
import { type ReportOptions } from '../report.js';
import type { FrameBox, Recording, StageProgress } from '../types.js';
import { type LocalTranscriberOptions } from './offline/transcriber.js';
import { type NodeActivity } from './platform.js';
/**
 * Recordings on disk in, the video-to-prompt/2 folder out. The same pipeline
 * as the browser's `distill` (one copy of it, `distillWith`) on the node
 * platform, plus what only a disk has: a transcript cache, the source video
 * linked in rather than copied, and a folder that can be re-rendered later
 * (`rebuildFolder`) when voices get names.
 */
export type VideoMode = 'link' | 'copy' | 'none';
/** What a transcriber can say about one take after it ran: what it cost, where the words came from. */
export interface TakeHeard {
    fromCache: boolean;
    /** Audio a paid engine billed, ms. */
    billedMs?: number;
    /** Languages the engine heard, in order (offline: Whisper's names, "english"). */
    languages?: string[];
    /** False when no diarizer ran (offline with --no-speakers). */
    speakersSeparated?: boolean;
}
/** A transcriber handed to `distillFiles` (one shared across a batch), optionally reporting per take. */
export interface FileTranscriber extends Transcriber {
    heard?(clipIndex: number): TakeHeard | undefined;
}
export interface DistillFilesOptions {
    /** The folder to write. Created; a previous output there is replaced. */
    out: string;
    /** The report's title. Default: the first file's name without its extension. */
    title?: string;
    /** Transcribe (Deepgram, or the local engine when `offline`). Default true. */
    transcribe?: boolean;
    /**
     * Nothing leaves the machine: Whisper on the local GPU instead of Deepgram,
     * and every non-loopback fetch refused for the length of the call. `true`
     * for the defaults, or the local transcriber's options.
     */
    offline?: boolean | LocalTranscriberOptions;
    /** Use this transcriber instead of building one (a batch shares one, so the model loads once). */
    transcriber?: FileTranscriber;
    /** Keyframes and contact sheets. Default true. */
    frames?: boolean;
    deepgram?: DeepgramOptions & {
        apiKey?: string;
    };
    /** Reuse a transcript already paid for. Default true. */
    cache?: boolean;
    /** How the source video joins the folder. Default `link` (a symlink at rec-NN/walkthrough.ext). */
    video?: VideoMode;
    /** Only this part of the picture (fractions), for every file. */
    crop?: FrameBox;
    sheetWidth?: number;
    /** Called with the pipeline's stage and the platform's own activity. */
    onProgress?: (event: VtpProgress) => void;
    signal?: AbortSignal;
}
export type VtpProgress = {
    kind: 'stage';
    stage: StageProgress;
} | NodeActivity;
export interface TakeSummary {
    part: number;
    source: string;
    dir: string;
    durationMs: number;
    frames: number;
    lines: number;
    speakers: {
        id: number;
        name?: string;
        talkMs?: number;
    }[];
    transcriber?: string;
    requestId?: string;
    /** Audio Deepgram billed for this take, ms; 0 when the transcript came from the cache or offline. */
    billedMs: number;
    fromCache: boolean;
    /** Offline: the languages Whisper heard. */
    languages?: string[];
    /** Offline: false when the voices weren't told apart. */
    speakersSeparated?: boolean;
}
export interface DistillFilesResult {
    ok: true;
    out: string;
    report: string;
    manifest: string;
    title: string;
    durationMs: number;
    duration: string;
    frames: number;
    lines: number;
    /** Most voices told apart in any one take. */
    speakers: number;
    transcriber?: string;
    requestIds: string[];
    billedMinutes: number;
    fromCache: boolean;
    /** The run was offline: nothing left the machine. */
    offline: boolean;
    takes: TakeSummary[];
    wallMs: number;
}
/**
 * The report's voice for a recording of anything: a call, a walkthrough, a
 * voice memo. Shared by a fresh run and `rebuildFolder`, so a rebuild reads
 * the same.
 */
export declare function vtpReportOptions(takes: Recording[], videoMode?: VideoMode, sources?: string[]): ReportOptions;
/** Recordings in, the folder out. */
export declare function distillFiles(paths: string[], opts: DistillFilesOptions): Promise<DistillFilesResult>;
export interface RebuildResult {
    ok: true;
    out: string;
    report: string;
    takes: {
        part: number;
        speakers: {
            id: number;
            name?: string;
            talkMs?: number;
        }[];
    }[];
}
/** `1=Sal` for every take, or `rec-02:1=Sal` / `2:1=Sal` for one. */
export type SpeakerNames = {
    part?: number;
    id: number;
    name: string;
}[];
/** Parse `1=Sal`, `rec-02:1=Sal`, `2:1=Sal`. */
export declare function parseSpeakerNames(args: string[]): SpeakerNames;
/**
 * Re-read a folder's recording.json files and write the report, MANIFEST,
 * transcripts and recording.json again: after naming voices, or after a
 * newer version of this library. Never transcribes and never touches frames.
 */
export declare function rebuildFolder(dir: string, names?: SpeakerNames): RebuildResult;
