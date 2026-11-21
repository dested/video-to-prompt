/**
 * Errors the CLI turns into exit codes and next steps. Each carries `hint`:
 * what to run or change, said so an agent can act on it.
 */

export class VtpError extends Error {
  constructor(
    message: string,
    readonly hint?: string
  ) {
    super(message)
    this.name = 'VtpError'
  }
}

/** A tool or package the run needs isn't there (ffmpeg, @napi-rs/canvas). Exit 3. */
export class MissingDependencyError extends VtpError {
  constructor(message: string, hint?: string) {
    super(message, hint)
    this.name = 'MissingDependencyError'
  }
}

/** No Deepgram key where one was looked for. Exit 3. */
export class MissingKeyError extends VtpError {
  constructor(message: string, hint?: string) {
    super(message, hint)
    this.name = 'MissingKeyError'
  }
}

/** The command line asked for something that can't be done. Exit 2. */
export class UsageError extends VtpError {
  constructor(message: string, hint?: string) {
    super(message, hint)
    this.name = 'UsageError'
  }
}

/** Offline mode caught something about to leave the machine, and stopped it. Exit 1. */
export class OfflineViolationError extends VtpError {
  constructor(message: string, hint?: string) {
    super(message, hint)
    this.name = 'OfflineViolationError'
  }
}
