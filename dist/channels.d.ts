/**
 * Recordings whose channels hold different people: a recorder that puts the
 * local mic on the left and the call (system audio) on the right. Pure and
 * browser-safe. The spec says, per channel, either who it is (one known
 * voice, "Sal") or `*` (anyone: the diarizer tells the voices apart). The
 * engine-specific part (Deepgram's multichannel response) lives in deepgram.ts.
 */
/** What one channel holds. */
export type ChannelRole = 
/** One known voice: every word on the channel is theirs. */
{
    kind: 'named';
    name: string;
}
/** Anyone: voices told apart by the diarizer, numbered. */
 | {
    kind: 'voices';
};
/**
 * `"Sal,*"` → channel 0 is Sal, channel 1 is diarized. Entries are separated
 * by commas; `*` is "anyone". Throws an Error saying what's wrong.
 */
export declare function parseChannels(spec: string): ChannelRole[];
/** The spec back as text, canonical: what a cache key and a label carry. */
export declare function channelsSpec(roles: ChannelRole[]): string;
/** The fields bleed detection reads; anything else on a word rides along. */
export interface TimedWord {
    word: string;
    start: number;
    end: number;
}
/** A channel's word and another channel's same word this close (seconds) are one sound heard twice. */
export declare const BLEED_WINDOW_SEC = 1;
/**
 * `own` without the words that are really `other`'s, picked up by `own`'s
 * microphone: a mic without headphones hears the call. A word of `own` is an
 * echo when `other` has the same word within BLEED_WINDOW_SEC of it; a run of
 * two or more echoes is bleed, and so is a lone echo standing apart from
 * everything else `own` said (an "okay" the call said and the mic caught).
 * One or two words beside bleed, said while the other channel was speaking
 * and with no other speech of `own` on their other side, go too: the engine
 * heard the same sentence a little differently on each channel. A lone echo inside `own`'s real speech stays:
 * two people say "yeah" at once.
 */
export declare function dropBleed<W extends TimedWord>(own: W[], other: TimedWord[]): {
    kept: W[];
    dropped: number;
};
/** Channels averaged into one: what a mono pipeline hears. */
export declare function mixDown(channels: Float32Array[]): Float32Array;
