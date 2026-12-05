import type { FrameEngine } from './decode.js';
import { type ExtractedFrames, type ExtractOptions } from './frames.js';
import { type GridFrame, type GridOptions } from './grids.js';
import { type ReportOptions } from './report.js';
import type { ClipInput, FrameBox, OutputFile, Recording, RecordingFrame, Session, Speaker, StageProgress, TranscriberId, TranscriptSegment } from './types.js';
/** "03 · 0:05", plus how long it lasted when the state didn't stick. Times are the report's (walkthrough) clock. */
export declare function tileLabel(frame: RecordingFrame, axisStart: number): string;
/**
 * What a transcriber hands back: the lines, or the lines plus the engine that
 * actually wrote them, for a transcriber that routes between several (a hosted
 * endpoint that prefers one provider and falls back to another).
 */
export type Heard = TranscriptSegment[] | {
    segments: TranscriptSegment[];
    label?: string;
    /** Voices by rank, when the engine told them apart (1.4+). Recomputed from the lines when absent. */
    speakers?: Speaker[];
    /** The provider's id for the request (1.4+), kept in recording.json. */
    requestId?: string;
};
/** Speech-to-text over the decoded narration. Return null to ship without words — never throw for "no transcript". */
export type TranscribeFn = (audio: Float32Array, ctx: {
    /** Always `SAMPLE_RATE` (16 kHz mono). */
    sampleRate: number;
    /** 0..1 through this clip's transcription. */
    onProgress: (fraction: number) => void;
    signal?: AbortSignal;
    /** Which clip this is (1.4+). `hash` is a content hash when the platform computed one: a cache key. */
    clip?: {
        name: string;
        index: number;
        hash?: string;
    };
    /** Each channel on its own, at `sampleRate` (1.7+), when the transcriber asked (`channels`). `audio` is their mix. */
    channels?: Float32Array[];
}) => Promise<Heard | null>;
export interface Transcriber {
    /** Short stable id, stored in recording.json ('whisper', 'groq', anything). */
    id: TranscriberId;
    /** How the report names it where it says who wrote the words (e.g. "Whisper large-v3-turbo, hosted"). Default: the id. A label `run` returns wins. */
    label?: string;
    /**
     * How many channels it wants apart (1.7+): the platform decodes the clip's
     * channels separately and `run` gets them in `ctx.channels`. Absent: the
     * mono mix only.
     */
    channels?: number;
    run: TranscribeFn;
}
/**
 * The cleanup pass after transcription: fix what a speech engine can't know —
 * product nouns, library names, acronyms. Must return the SAME number of
 * segments with only `text` changed, or null to keep the originals. Timings
 * never cross this boundary.
 */
export type Polisher = (segments: TranscriptSegment[], ctx: {
    signal?: AbortSignal;
}) => Promise<TranscriptSegment[] | null>;
export interface DistillOptions {
    title: string;
    /** No transcriber = the walkthrough ships without words. */
    transcriber?: Transcriber;
    /** No polisher = the transcript ships as transcribed. */
    polish?: Polisher;
    onProgress?: (p: StageProgress) => void;
    signal?: AbortSignal;
    /** Branding/wording for report.md and MANIFEST.txt. */
    report?: ReportOptions;
    /** Contact sheet width in px. Default 2000 (Claude Code's display limit); 2576 suits a model fed through the API. */
    sheetWidth?: number;
    /** Frame decoding: 'auto' (default) uses WebCodecs where it can and seeks otherwise. */
    frameEngine?: FrameEngine | 'auto';
    /** Put each take's own video in the file set. Default true. */
    includeVideo?: boolean;
    /**
     * Pull keyframes and draw contact sheets. Default true. False when the video
     * itself is the deliverable and stills would only be storage: the takes
     * carry no frames and the stage never reports progress.
     */
    keyframes?: boolean;
}
/** How the clip a platform reads is filed: name, MIME, recording time, crop. */
export interface ClipFacts {
    name: string;
    /** MIME, as a File's `type` would say it. */
    type: string;
    /** ms since epoch the clip was recorded (its mtime); 0 when unknown. */
    lastModified: number;
    /** `lastModified` marks when the recording ended (a file's mtime), not when it began. */
    stampedAtEnd?: boolean;
    crop?: FrameBox;
}
/** What a platform's frame extractor hands back: the browser's `ExtractedFrames`, with any engine name. */
export type PlatformFrames = Omit<ExtractedFrames, 'engine'> & {
    engine: string;
};
/**
 * Everything in a distill that touches media. The browser's (WebCodecs,
 * `<video>`, canvas) is the default; `@dested/video-to-prompt/node` brings one
 * built on ffmpeg. The pipeline around it (order, rollback, the file set, the
 * report) is the same code for both.
 */
export interface MediaPlatform<C> {
    describe(clip: C): ClipFacts;
    probe(clip: C, signal?: AbortSignal): Promise<{
        durationMs: number;
        hasVideo: boolean;
    }>;
    /** 16 kHz mono, or null when there is no audible audio. */
    decodeAudio(clip: C, signal?: AbortSignal): Promise<Float32Array | null>;
    /**
     * 16 kHz, each of the clip's first `count` channels on its own (1.7+), or
     * null when none is audible. Needed only by a transcriber that asks for
     * channels; throw when the clip has a different number.
     */
    decodeChannels?(clip: C, count: number, signal?: AbortSignal): Promise<Float32Array[] | null>;
    extractFrames(clip: C, durationMs: number, opts: ExtractOptions): Promise<PlatformFrames>;
    makeGrids(frames: GridFrame[], opts: GridOptions): Promise<Blob[]>;
    /** The take's own video, when it travels in the file set. */
    video?(clip: C): Blob | undefined;
    /** A content hash, handed to the transcriber as a cache key. */
    hash?(clip: C, signal?: AbortSignal): Promise<string | undefined>;
    /**
     * Whether audio must be released before frames are read. The browser says
     * yes (a phone tab dies holding both); a platform with memory to spare may
     * start reading frames while the words are still coming.
     */
    audioFirst?: boolean;
}
export interface DistillOutput {
    session: Session;
    takes: Recording[];
    /** The whole file set: report.md, MANIFEST.txt, rec-NN/… — paths are walkthrough-relative. */
    files: OutputFile[];
    /** Same bytes as the `report.md` entry in `files`, for callers that want the text directly. */
    report: string;
    manifest: string;
    frameCount: number;
    lineCount: number;
    durationMs: number;
    transcribed: boolean;
    polished: boolean;
    /** For each take, the position in `clips` it came from (takes are ordered by recording time). 1.4+. */
    order: number[];
}
/** The browser's media: WebCodecs or `<video>` seeking, canvas, OfflineAudioContext. */
export declare function browserPlatform(opts?: Pick<DistillOptions, 'frameEngine' | 'includeVideo'>): MediaPlatform<ClipInput>;
export declare function distill(clips: ClipInput[], opts: DistillOptions): Promise<DistillOutput>;
/** `distill` over any platform's clips: the browser's files, or paths an ffmpeg platform reads. */
export declare function distillWith<C>(clips: C[], platform: MediaPlatform<C>, opts: DistillOptions): Promise<DistillOutput>;
