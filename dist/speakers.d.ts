import type { Speaker, TranscriptSegment } from './types.js';
/** Talk time per voice, ranked as the lines already carry it, with any names `known` gives. */
export declare function speakerStats(lines: TranscriptSegment[], known?: Speaker[]): Speaker[];
/**
 * Renumber raw diarizer ids (any integers, in any order) to ranks: 1 is who
 * spoke the most, ties to whoever spoke first. `talk` is time per raw id.
 */
export declare function rankByTalk(talk: Map<number, number>, firstHeard: Map<number, number>): Map<number, number>;
/** How a voice is written in front of its lines: its name, else `S1`. */
export declare function speakerTag(id: number, speakers: Speaker[] | undefined): string;
/**
 * Give voices names: `{ 1: 'Sal', 2: 'Steven' }`. A blank name takes one
 * away. Ranks the take doesn't have are refused, so a typo can't name a voice
 * nobody heard.
 */
export declare function nameSpeakers(speakers: Speaker[], names: Record<number, string>): {
    speakers: Speaker[];
    unknown: number[];
};
