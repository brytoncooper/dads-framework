/** One scheduled tick under a lock shared by every replica of an application. */
import type { JobLog } from "../core/index.js";

/** Gives the lock back. A rejection is logged; the scheduler carries on. */
export type ReleaseScheduledRunLock = () => Promise<void>;

/** The tick asking for a lock. */
export type ScheduledRunTick = {
  readonly scheduleId: string;
  /**
   * Aborts when the queue closes or a newer tick of this schedule fires. A
   * lock that waits must then resolve `null`, or `close()` waits with it.
   */
  readonly signal: AbortSignal;
};

/**
 * Tries to take the lock before one scheduled run of `jobName`. Resolves `null`
 * when it is held elsewhere. A rejection skips the run too.
 */
export type AcquireScheduledRunLock = (
  jobName: string,
  tick: ScheduledRunTick,
) => Promise<ReleaseScheduledRunLock | null>;

/** Runs a tick only while it holds the lock, and always gives the lock back. */
export class ScheduledRunGuard {
  private readonly waits = new Map<string, AbortController>();

  constructor(
    private readonly log: JobLog,
    private readonly acquire: AcquireScheduledRunLock,
  ) {}

  /** Never rejects for a lock failure: no lock means no run. */
  async runLocked(jobName: string, scheduleId: string, run: () => Promise<void>): Promise<void> {
    const release = await this.tryAcquire(jobName, scheduleId);
    if (release === null) {
      return;
    }
    try {
      await run();
    } finally {
      await this.releaseLock(jobName, scheduleId, release);
    }
  }

  /** Tell every lock still waiting that its tick is no longer wanted. */
  abortWaits(): void {
    for (const wait of this.waits.values()) {
      wait.abort();
    }
  }

  private async releaseLock(jobName: string, scheduleId: string, release: ReleaseScheduledRunLock): Promise<void> {
    try {
      await release();
    } catch (error) {
      this.log.error(
        { event: "job.schedule.unlock_error", jobName, scheduleId, err: error },
        "job schedule unlock failed",
      );
    }
  }

  private async tryAcquire(jobName: string, scheduleId: string): Promise<ReleaseScheduledRunLock | null> {
    this.waits.get(scheduleId)?.abort();
    const wait = new AbortController();
    this.waits.set(scheduleId, wait);
    try {
      const release = await this.acquire(jobName, { scheduleId, signal: wait.signal });
      if (wait.signal.aborted) {
        if (release !== null) {
          await this.releaseLock(jobName, scheduleId, release);
        }
        return null;
      }
      if (release === null) {
        this.log.info(
          { event: "job.schedule.skipped_locked", jobName, scheduleId },
          "job schedule held elsewhere; tick skipped",
        );
      }
      return release;
    } catch (error) {
      if (!isAbortedLockError(wait.signal, error)) {
        this.log.error(
          { event: "job.schedule.lock_error", jobName, scheduleId, err: error },
          "job schedule lock failed; tick skipped",
        );
      }
      return null;
    } finally {
      if (this.waits.get(scheduleId) === wait) {
        this.waits.delete(scheduleId);
      }
    }
  }
}

function isAbortedLockError(signal: AbortSignal, error: unknown): boolean {
  if (!signal.aborted) {
    return false;
  }
  return error === signal.reason || (error instanceof Error && error.name === "AbortError");
}
