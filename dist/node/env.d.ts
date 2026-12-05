/**
 * Where the Deepgram key comes from: the environment first, then this
 * package's own `.env` (found from where the code lives, not the working
 * directory, so `vtp` run from any folder finds it). The value is never
 * printed; a fingerprint names it.
 */
/** The package root: two levels up from src/node or dist/node. */
export declare const PACKAGE_ROOT: string;
export declare const PACKAGE_ENV: string;
export interface ResolvedKey {
    key: string;
    /** `env` or the .env file it came from. */
    source: string;
    /** First 12 hex of its sha256, as the `keys` vault prints it. */
    fingerprint: string;
}
export declare function fingerprint(key: string): string;
/** KEY=value lines; quotes stripped, comments and blanks skipped. */
export declare function parseDotenv(text: string): Record<string, string>;
/** The key, or null when neither place has one. Throws when one is there but malformed. */
export declare function findDeepgramKey(env?: NodeJS.ProcessEnv): ResolvedKey | null;
export declare const KEY_HINT: string;
export declare function requireDeepgramKey(env?: NodeJS.ProcessEnv): ResolvedKey;
