/**
 * Errors the CLI turns into exit codes and next steps. Each carries `hint`:
 * what to run or change, said so an agent can act on it.
 */
export declare class VtpError extends Error {
    readonly hint?: string | undefined;
    constructor(message: string, hint?: string | undefined);
}
/** A tool or package the run needs isn't there (ffmpeg, @napi-rs/canvas). Exit 3. */
export declare class MissingDependencyError extends VtpError {
    constructor(message: string, hint?: string);
}
/** No Deepgram key where one was looked for. Exit 3. */
export declare class MissingKeyError extends VtpError {
    constructor(message: string, hint?: string);
}
/** The command line asked for something that can't be done. Exit 2. */
export declare class UsageError extends VtpError {
    constructor(message: string, hint?: string);
}
/** Offline mode caught something about to leave the machine, and stopped it. Exit 1. */
export declare class OfflineViolationError extends VtpError {
    constructor(message: string, hint?: string);
}
