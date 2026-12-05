import type { DeepgramWord } from '../../deepgram.js';
import type { DiarizeJob, Turn } from './diarize-core.js';
export { DIARIZE_THRESHOLD, DIARIZER_HINT, diarizerReady, type Turn } from './diarize-core.js';
export declare function diarize(audio: Float32Array, opts: Omit<DiarizeJob, 'audio' | 'threads'> & {
    threads?: number;
    signal?: AbortSignal;
}): Promise<Turn[]>;
/**
 * Each word takes the voice whose turns overlap it most; a word in a gap
 * takes the nearest turn within NEAR_SEC, else stays unassigned. Pure.
 */
export declare function assignSpeakers(words: DeepgramWord[], turns: Turn[]): DeepgramWord[];
