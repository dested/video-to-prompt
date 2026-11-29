export declare function isLoopback(url: string | URL): boolean;
/** Environment for a child process in offline mode: no proxy to route through, every hub told it's offline. */
export declare function offlineChildEnv(env?: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
/**
 * Refuse every non-loopback fetch until the returned function is called.
 * Nested calls stack; the last release restores the real fetch.
 */
export declare function enforceOffline(): () => void;
