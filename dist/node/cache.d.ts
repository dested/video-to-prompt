/**
 * Transcripts already paid for. A Deepgram response is kept raw, keyed by the
 * file's content hash and the exact request (model, language, keyterms…), so
 * a re-run of the same file with the same options never bills again, and a
 * better mapping of words to lines still applies to an old answer.
 */
export declare function cacheDir(env?: NodeJS.ProcessEnv): string;
export declare function transcriptKey(fileHash: string, request: string): string;
export declare function readCached(key: string, env?: NodeJS.ProcessEnv): unknown;
/** Written whole or not at all: a crash mid-write must not leave half a JSON to read later. */
export declare function writeCached(key: string, raw: unknown, env?: NodeJS.ProcessEnv): string;
