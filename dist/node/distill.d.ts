import { type DeepgramOptions } from '../deepgram.js';
import { type ReportOptions } from '../report.js';
import type { FrameBox, Recording, StageProgress } from '../types.js';
import { type NodeActivity } from './platform.js';
/**
 * Recordings on disk in, the video-to-prompt/2 folder out. The same pipeline
 * as the browser's `distill` (one copy of it, `distillWith`) on the node
 * platform, plus what only a disk has: a transcript cache, the source video
 * linked in rather than copied, and a folder that can be re-rendered later
 * (`rebuildFolder`) when voices get names.
 */
export type VideoMode = 'link' | 'copy' | 'none';
export interface DistillFilesOptions {
    /** The folder to write. Created; a previous output there is replaced. */
    out: string;
    /** The report's title. Default: the first file's name without its extension. */
    title?: string;
    /** Transcribe with Deepgram. Default true. */
    transcribe?: boolean;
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
    /** Audio Deepgram billed for this take, ms; 0 when the transcript came from the cache. */
    billedMs: number;
    fromCache: boolean;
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
