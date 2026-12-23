import { describeException } from "@dads-framework/core/runtime/diagnostics";

import { HandlerTimeoutError } from "../http-errors.js";

type Deadline = {
  readonly promise: Promise<never>;
  readonly cancel: () => void;
  readonly didTimeOut: () => boolean;
};

type OrphanLog = { warn(obj: object, msg?: string): void };

function startDeadline(ms: number, routePath: string): Deadline {
  let timedOut = false;
  let timer: NodeJS.Timeout | undefined;
  const promise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      reject(new HandlerTimeoutError(routePath, ms));
    }, ms);
    // The deadline must never keep the process alive on its own.
    timer.unref();
  });
  return {
    promise,
    cancel: () => {
      clearTimeout(timer);
    },
    didTimeOut: () => timedOut,
  };
}

function logOrphanRejection(routePath: string, error: unknown, log: OrphanLog): void {
  try {
    log.warn({ event: "handler.orphaned-rejection", routePath, err: error }, "timed-out handler eventually rejected");
  } catch {
    try {
      const summary = describeException(error);
      log.warn(
        {
          event: "handler.orphaned-rejection",
          routePath,
          errorType: summary.type,
          errorMessage: summary.message,
          serializationFailed: true,
        },
        "timed-out handler eventually rejected",
      );
    } catch {
      // An orphaned rejection must never escape as an unhandled rejection.
    }
  }
}

/**
 * A timed-out handler keeps running after its socket is released; its
 * eventual rejection must land in the log, never as an unhandled rejection
 * that kills the process.
 */
function drainOrphan(work: Promise<unknown>, routePath: string, log: OrphanLog): void {
  void work.catch((error: unknown) => {
    logOrphanRejection(routePath, error, log);
  });
}

function toError(value: unknown): unknown {
  try {
    if (value instanceof Error) return value;
  } catch {
    return value;
  }
  try {
    return new Error(String(value));
  } catch {
    return value;
  }
}

/**
 * Races work against a hard deadline (process-discipline bar: a hung
 * handler cannot pin a socket). The timer is cleared on settle and never
 * holds the event loop; on timeout the orphaned work is drained into the
 * log and a `HandlerTimeoutError` propagates to the error handler (503).
 */
export async function withDeadline<T>(work: Promise<T>, ms: number, routePath: string, log: OrphanLog): Promise<T> {
  const deadline = startDeadline(ms, routePath);
  try {
    return await Promise.race([work, deadline.promise]);
  } catch (error) {
    if (deadline.didTimeOut()) {
      drainOrphan(work, routePath, log);
    }
    throw toError(error);
  } finally {
    deadline.cancel();
  }
}
