import type { Writable } from "node:stream";

/** The codes a stream reports when the process at its other end is gone. */
const CLIENT_GONE_CODES: ReadonlySet<unknown> = new Set([
  "EPIPE",
  "ECONNRESET",
  "ERR_STREAM_DESTROYED",
  "ERR_STREAM_PREMATURE_CLOSE",
]);

/** Whether a stream failed because the client went away, which ends a session rather than breaking it. */
export function isClientGone(error: unknown): boolean {
  return error instanceof Error && "code" in error && CLIENT_GONE_CODES.has(error.code);
}

/** Writes lines to a stream, each settled before the next, so a slow reader slows the server. */
export class LineWriter {
  /**
   * A failed write also emits `error`, which is fatal to the process when
   * unheard. The write's own callback is what reports it.
   */
  private readonly ignoreReportedError = (): void => undefined;

  constructor(private readonly output: Writable) {
    output.on("error", this.ignoreReportedError);
  }

  write(line: string): Promise<void> {
    return new Promise((resolve, reject) => {
      this.output.write(`${line}\n`, (error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  }

  /** Stops listening, once a failed write's `error` event has had its turn. */
  release(): void {
    setImmediate(() => this.output.off("error", this.ignoreReportedError));
  }
}
