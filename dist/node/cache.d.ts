/**
 * Transcripts already paid for (or already computed, offline). A Deepgram response is kept raw, keyed by the
 * file's content hash and the exact request (model, language, keyterms…), so
 * a re-run of the same file with the same options never bills again, and a
 * better mapping of words to lines still applies to an old answer.
 */
export declare function cacheDir(env?: NodeJS.ProcessEnv): string;
export declare function transcriptKey(fileHash: string, request: string): string;
/** Each engine keeps its answers in its own folder: `deepgram` (paid for) and `offline` (computed here). */
export type CacheSpace = 'deepgram' | 'offline';
export declare function readCached(key: string, env?: NodeJS.ProcessEnv, space?: CacheSpace): unknown;
/** Written whole or not at all: a crash mid-write must not leave half a JSON to read later. */
export declare function writeCached(key: string, raw: unknown, env?: NodeJS.ProcessEnv, space?: CacheSpace): string;
