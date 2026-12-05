import { z } from 'zod';
import { type ChannelRole } from './channels.js';
import type { Heard, Transcriber } from './distill.js';
import type { Speaker, TranscriptSegment } from './types.js';
/**
 * The built-in speech engine: Deepgram's pre-recorded API, one request per
 * take, so the diarizer numbers voices across the whole file rather than per
 * chunk. Browser-safe (fetch only). A browser authenticates with a short-lived
 * token its server mints (`fetchToken`); a server or the CLI with the key.
 *
 * The mapping from Deepgram's words to the format's lines lives here once, for
 * every caller: the CLI, a browser distill, a host re-reading a cached
 * response.
 */
export declare const DEEPGRAM_LISTEN_URL = "https://api.deepgram.com/v1/listen";
export declare const DEEPGRAM_GRANT_URL = "https://api.deepgram.com/v1/auth/grant";
/** Deepgram's most accurate pre-recorded model (checked 2026-11-20: Flux is streaming-only). */
export declare const DEEPGRAM_MODEL = "nova-3";
export interface DeepgramOptions {
    /** Default `nova-3`. */
    model?: string;
    /** BCP-47 tag, default `en`. `multi` for code-switching speech. */
    language?: string;
    /** Names and jargon to listen for (keyterm prompting, nova-3): people, products, places. */
    keyterms?: string[];
    /** Tell voices apart (diarization). Default true. */
    diarize?: boolean;
    /**
     * Keep this audio out of Deepgram's Model Improvement Program. Default true:
     * recordings are private by default (opting out stopped costing more in
     * March 2026 for pay-as-you-go and Growth plans).
     */
    mipOptOut?: boolean;
    /** Transcribe each channel on its own (1.7+): `multichannel=true`. */
    multichannel?: boolean;
}
/** The query string for one pre-recorded request. */
export declare function deepgramParams(opts?: DeepgramOptions): URLSearchParams;
/** Trimmed, de-duplicated, capped. Weights (`term:2`) aren't supported and would silently boost nothing, so they're stripped. */
export declare function cleanKeyterms(terms: string[] | undefined): string[];
declare const word: z.ZodObject<{
    word: z.ZodString;
    punctuated_word: z.ZodOptional<z.ZodString>;
    start: z.ZodNumber;
    end: z.ZodNumber;
    confidence: z.ZodOptional<z.ZodNumber>;
    speaker: z.ZodOptional<z.ZodNumber>;
    speaker_confidence: z.ZodOptional<z.ZodNumber>;
}, z.core.$strip>;
/** The parts of a pre-recorded response this library reads. Everything else rides along unread. */
export declare const deepgramResponseSchema: z.ZodObject<{
    metadata: z.ZodObject<{
        request_id: z.ZodString;
        duration: z.ZodOptional<z.ZodNumber>;
        channels: z.ZodOptional<z.ZodNumber>;
        models: z.ZodOptional<z.ZodArray<z.ZodString>>;
        model_info: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodObject<{
            name: z.ZodOptional<z.ZodString>;
            version: z.ZodOptional<z.ZodString>;
            arch: z.ZodOptional<z.ZodString>;
        }, z.core.$strip>>>;
    }, z.core.$strip>;
    results: z.ZodObject<{
        channels: z.ZodArray<z.ZodObject<{
            alternatives: z.ZodArray<z.ZodObject<{
                transcript: z.ZodOptional<z.ZodString>;
                words: z.ZodOptional<z.ZodArray<z.ZodObject<{
                    word: z.ZodString;
                    punctuated_word: z.ZodOptional<z.ZodString>;
                    start: z.ZodNumber;
                    end: z.ZodNumber;
                    confidence: z.ZodOptional<z.ZodNumber>;
                    speaker: z.ZodOptional<z.ZodNumber>;
                    speaker_confidence: z.ZodOptional<z.ZodNumber>;
                }, z.core.$strip>>>;
            }, z.core.$strip>>;
        }, z.core.$strip>>;
    }, z.core.$strip>;
}, z.core.$strip>;
export type DeepgramResponse = z.infer<typeof deepgramResponseSchema>;
export type DeepgramWord = z.infer<typeof word>;
/** A pre-recorded response, checked. Throws an error naming what was wrong. */
export declare function parseDeepgram(json: unknown): DeepgramResponse;
export interface DeepgramTranscript {
    segments: TranscriptSegment[];
    speakers: Speaker[];
    requestId: string;
    /** The audio Deepgram heard (and bills), ms. */
    durationMs: number;
    /** "Deepgram nova-3, voices told apart". */
    label: string;
    /** Deepgram's own name and version of the model that ran, when it said. */
    model?: string;
}
/**
 * Names spelled as the caller spelled them: a keyterm the engine heard but
 * cased its own way ("Lucy" for LUCY) takes the keyterm's casing. Only where
 * the word was already capitalized, so "a dash of" never becomes "a DASH of".
 */
export declare function matchKeytermCase(text: string, keyterms?: string[]): string;
/** Words → the format's lines and voices. The one mapping every caller uses. */
export declare function transcriptFromDeepgram(res: DeepgramResponse, opts?: {
    keyterms?: string[];
}): DeepgramTranscript;
/** One voice of a channelled transcript: the id its lines carry, and where it was heard. */
export interface ChannelVoice {
    id: number;
    /** 0-based channel. */
    channel: number;
    /** Set for a channel the spec named: the one voice on it. */
    name?: string;
}
export interface ChannelTranscript extends DeepgramTranscript {
    voices: ChannelVoice[];
    /** Words dropped from named channels as bleed (their mic heard another channel). */
    bleedWords: number;
}
/**
 * A multichannel response (`multichannel=true`) → one transcript. Each
 * channel is read as its `roles` entry says: a named channel's words are all
 * that person's (minus bleed: words another channel said at the same moment,
 * picked up by an open mic); a `*` channel's voices are the diarizer's. A
 * channel with nothing on it adds nothing. With `audio` (each channel's
 * 16 kHz PCM), every line is also checked against its own channel's sound
 * (dropUnheard), so a silent channel can't invent a voice.
 *
 * Voice ids: the named channels first, in channel order (so "Sal" is S1 in
 * every take he spoke in), then the diarized voices, most talk first. Only
 * voices with a line get an id.
 */
export declare function transcriptFromChannels(res: DeepgramResponse, roles: ChannelRole[], opts?: {
    keyterms?: string[];
    audio?: Float32Array[];
    sampleRate?: number;
}): ChannelTranscript;
/** "channel 1 is Sal; channel 2's voices told apart by its diarizer" (channels counted from 1). */
export declare function channelsLabel(roles: ChannelRole[]): string;
/**
 * Words into lines a person reads and a frame can be pinned to: a line never
 * spans two voices or a long pause, closes at a sentence end once it has some
 * substance, and never runs past HARD_MAX_MS. Voices are ranked by talk time.
 */
export declare function linesFromWords(words: DeepgramWord[], opts?: {
    /** Raw speaker id → the id lines carry. Default: ranked by talk time. Ids it lacks stay as they are. */
    rank?: Map<number, number>;
}): TranscriptSegment[];
/** The one fetch call this module makes; the global fetch fits it, and so does a test's fake. */
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;
/** The audio as it goes over the wire. */
export interface EncodedAudio {
    body: Blob;
    contentType: string;
}
export interface DeepgramTranscriberOptions extends DeepgramOptions {
    /**
     * A long-lived API key: servers and the CLI only. Never put one in a
     * browser bundle; give the browser `fetchToken` instead.
     */
    apiKey?: string;
    /**
     * A short-lived token for each request, minted by your server
     * (`mintDeepgramToken` on `@dested/video-to-prompt/node`). Called right
     * before the upload, so a 60 s token is plenty.
     */
    fetchToken?: (signal?: AbortSignal) => Promise<string>;
    /**
     * The audio's wire format. Default: 16-bit PCM WAV (every browser can make
     * one). With `channels`, the third argument holds each channel and the
     * encoding must keep them apart (`audio` is their mix).
     */
    encode?: (audio: Float32Array, sampleRate: number, channels?: Float32Array[]) => Promise<EncodedAudio>;
    /**
     * What each channel of the recording holds (1.7+): `parseChannels("Sal,*")`.
     * The request becomes `multichannel=true`, the platform hands the channels
     * over separately, and the transcript is built per channel (bleed dropped
     * from named ones). Absent: the mix, as always.
     */
    channels?: ChannelRole[];
    /** Answer from here instead of asking Deepgram (a cache). Return null to ask. */
    cached?: (key: string | undefined) => Promise<unknown>;
    /** Every fresh response, raw, for a cache to keep. */
    onResponse?: (raw: unknown, key: string | undefined) => Promise<void> | void;
    /** Every answer, fresh or cached, with what it cost: for a caller that reports billing. */
    onHeard?: (heard: DeepgramHeard, clip: {
        name: string;
        index: number;
    } | undefined) => void;
    /** Default: the global fetch. */
    fetch?: FetchLike;
}
/** What a run of the Deepgram transcriber hands back: the lines, plus the request behind them. */
export type DeepgramHeard = Extract<Heard, {
    segments: TranscriptSegment[];
}> & {
    requestId: string;
    billedMs: number;
    fromCache: boolean;
    /** With `channels`: which channel each voice was heard on, and the named ones' names. */
    voices?: ChannelVoice[];
    /** With `channels`: words dropped from named channels as bleed. */
    bleedWords?: number;
};
/**
 * A `Transcriber` for `distill`: the take's audio to Deepgram in one request,
 * words back as lines with voices ranked. With `cached`, a take heard before
 * costs nothing.
 */
export declare function deepgramTranscriber(opts: DeepgramTranscriberOptions): Transcriber;
/** Deepgram's own words for a refusal, plus what to do about it. */
export declare function deepgramError(status: number, body: string): string;
/** Deepgram's short-lived token (a JWT, Bearer scheme) and how long it lasts. */
export declare const deepgramGrantSchema: z.ZodObject<{
    access_token: z.ZodString;
    expires_in: z.ZodOptional<z.ZodNumber>;
}, z.core.$strip>;
/**
 * Server side: trade the long-lived key for a token a browser may hold
 * (`POST /v1/auth/grant`, up to 3600 s, default here 60). Exported from the
 * node entry; it lives here only because it is plain fetch.
 */
export declare function mintDeepgramToken(apiKey: string, opts?: {
    ttlSeconds?: number;
    fetch?: FetchLike;
    signal?: AbortSignal;
}): Promise<{
    token: string;
    expiresIn: number;
}>;
export {};
