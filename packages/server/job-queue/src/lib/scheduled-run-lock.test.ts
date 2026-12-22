/**
 * A scheduled tick runs only while it holds the shared lock, gives the lock
 * back however the run ends, and skips the run when it cannot be sure.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { InProcessJobQueue } from "./in-process-job-queue.js";
import type { AcquireScheduledRunLock, ScheduledRunTick } from "./scheduled-run-lock.js";
import { defineJob, intervalSchedule } from "../core/index.js";

const heartbeat = (run: () => Promise<void>) =>
  defineJob({
    name: "heartbeat",
    payload: z.strictObject({}),
    retry: { attempts: 1, backoffMs: 1 },
    schedules: [intervalSchedule({ id: "heartbeat.every-second", everyMs: 1_000, payload: {} })],
    run,
  });

const recordingLog = () => {
  const info: object[] = [];
  const error: object[] = [];
  return { info, error, log: { info: (e: object) => info.push(e), error: (e: object) => error.push(e) } };
};

async function startQueue(acquireScheduledRunLock: AcquireScheduledRunLock, run: () => Promise<void>) {
  const recorded = recordingLog();
  const queue = new InProcessJobQueue(recorded.log, "dads-api", { acquireScheduledRunLock });
  queue.register([heartbeat(run)]);
  await queue.start();
  return { queue, recorded };
}

const tickFields = { jobName: "heartbeat", scheduleId: "heartbeat.every-second" };

describe("InProcessJobQueue scheduled run lock", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 0 });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("locks by job name, runs once, and releases after success", async () => {
    const steps: string[] = [];
    const { queue } = await startQueue(
      (jobName, { scheduleId }) => {
        steps.push(`lock:${jobName}:${scheduleId}`);
        return Promise.resolve(() => {
          steps.push("unlock");
          return Promise.resolve();
        });
      },
      () => {
        steps.push("run");
        return Promise.resolve();
      },
    );

    await vi.advanceTimersByTimeAsync(1_000);
    await queue.close();

    expect(steps).toEqual(["lock:heartbeat:heartbeat.every-second", "run", "unlock"]);
    expect(await queue.inspect()).toMatchObject({ counts: { waiting: 0, active: 0, completed: 1, failed: 0 } });
  });

  it("releases after a run that rejects", async () => {
    const release = vi.fn(() => Promise.resolve());
    const { queue, recorded } = await startQueue(
      () => Promise.resolve(release),
      () => Promise.reject(new Error("boom")),
    );

    await vi.advanceTimersByTimeAsync(1_000);
    await queue.close();

    expect(release).toHaveBeenCalledTimes(1);
    expect(recorded.error).toContainEqual(expect.objectContaining({ event: "job.failed", jobName: "heartbeat" }));
    expect(await queue.inspect()).toMatchObject({ counts: { waiting: 0, active: 0, failed: 1 } });
  });

  it("lets only one of two replicas run the same tick", async () => {
    const held = new Set<string>();
    const acquire: AcquireScheduledRunLock = (jobName) => {
      if (held.has(jobName)) {
        return Promise.resolve(null);
      }
      held.add(jobName);
      return Promise.resolve(() => {
        held.delete(jobName);
        return Promise.resolve();
      });
    };
    let finish: (() => void) | undefined;
    const run = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const first = await startQueue(acquire, run);
    const second = await startQueue(acquire, run);

    await vi.advanceTimersByTimeAsync(1_000);

    expect(run).toHaveBeenCalledTimes(1);
    expect(second.recorded.info).toContainEqual({ event: "job.schedule.skipped_locked", ...tickFields });
    expect(second.recorded.error).toEqual([]);
    expect((await second.queue.inspect()).counts).toMatchObject({ waiting: 0, active: 0, completed: 0, failed: 0 });
    finish?.();
    await Promise.all([first.queue.close(), second.queue.close()]);
    expect(held.size).toBe(0);
  });

  it.each([
    ["rejects", () => Promise.reject(new Error("store unreachable"))],
    [
      "throws",
      () => {
        throw new Error("store unreachable");
      },
    ],
  ])("does not run when acquisition %s, and tries again next tick", async (_how, fail) => {
    let attempts = 0;
    const run = vi.fn(() => Promise.resolve());
    const { queue, recorded } = await startQueue(() => {
      attempts += 1;
      return attempts === 1 ? fail() : Promise.resolve(() => Promise.resolve());
    }, run);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(run).not.toHaveBeenCalled();
    expect(recorded.error).toContainEqual(expect.objectContaining({ event: "job.schedule.lock_error", ...tickFields }));

    await vi.advanceTimersByTimeAsync(1_000);
    await queue.close();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("logs a failed release and keeps scheduling", async () => {
    const run = vi.fn(() => Promise.resolve());
    const { queue, recorded } = await startQueue(
      () => Promise.resolve(() => Promise.reject(new Error("connection lost"))),
      run,
    );

    await vi.advanceTimersByTimeAsync(2_000);
    await queue.close();

    expect(run).toHaveBeenCalledTimes(2);
    expect(recorded.error).toContainEqual(
      expect.objectContaining({ event: "job.schedule.unlock_error", ...tickFields }),
    );
    expect(await queue.inspect()).toMatchObject({ counts: { completed: 2, failed: 0 } });
  });

  it("aborts a waiting lock when a newer tick fires and when the queue closes", async () => {
    const ticks: ScheduledRunTick[] = [];
    const run = vi.fn(() => Promise.resolve());
    const { queue, recorded } = await startQueue((_jobName, tick) => {
      ticks.push(tick);
      return new Promise((resolve) => {
        tick.signal.addEventListener("abort", () => {
          resolve(null);
        });
      });
    }, run);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(ticks.map((tick) => tick.signal.aborted)).toEqual([true, false]);
    await queue.close();

    expect(ticks[1]?.signal.aborted).toBe(true);
    expect(run).not.toHaveBeenCalled();
    expect(recorded.info).not.toContainEqual(expect.objectContaining({ event: "job.schedule.skipped_locked" }));
  });

  it("waits on close for a lock granted late, then releases without running", async () => {
    let grant: (() => void) | undefined;
    const release = vi.fn(() => Promise.resolve());
    const run = vi.fn(() => Promise.resolve());
    const { queue } = await startQueue(
      () =>
        new Promise((resolve) => {
          grant = () => {
            resolve(release);
          };
        }),
      run,
    );
    await vi.advanceTimersByTimeAsync(1_000);

    let closed = false;
    const closing = queue.close().then(() => {
      closed = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(closed).toBe(false);

    grant?.();
    await closing;
    expect(run).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("releases a superseded tick granted late without running it", async () => {
    const grants: (() => void)[] = [];
    const releases = [vi.fn(() => Promise.resolve()), vi.fn(() => Promise.resolve())];
    const run = vi.fn(() => Promise.resolve());
    let attempt = 0;
    const { queue } = await startQueue(() => {
      const index = attempt;
      attempt += 1;
      const release = releases[index] ?? vi.fn(() => Promise.resolve());
      return new Promise((resolve) => {
        grants.push(() => {
          resolve(release);
        });
      });
    }, run);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(grants).toHaveLength(2);

    grants[0]?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(run).not.toHaveBeenCalled();
    expect(releases[0]).toHaveBeenCalledTimes(1);

    grants[1]?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(1);
    expect(releases[1]).toHaveBeenCalledTimes(1);
    await queue.close();
  });

  it("does not log a lock error when an abort-aware hook rejects with the abort reason", async () => {
    const run = vi.fn(() => Promise.resolve());
    const { queue, recorded } = await startQueue(
      (_jobName, { signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            reject(signal.reason instanceof Error ? signal.reason : new Error("aborted"));
          });
        }),
      run,
    );

    await vi.advanceTimersByTimeAsync(1_000);
    await queue.close();

    expect(run).not.toHaveBeenCalled();
    expect(recorded.error).toEqual([]);
  });

  it("does not re-arm a schedule when close is called synchronously inside the lock hook", async () => {
    let calls = 0;
    const run = vi.fn(() => Promise.resolve());
    const recorded = recordingLog();
    const queue = new InProcessJobQueue(recorded.log, "dads-api", {
      acquireScheduledRunLock: () => {
        calls += 1;
        void queue.close();
        return Promise.resolve(null);
      },
    });
    queue.register([heartbeat(run)]);
    await queue.start();

    await vi.advanceTimersByTimeAsync(4_000);
    await queue.close();

    expect(calls).toBe(1);
    expect(run).not.toHaveBeenCalled();
  });

  it("leaves a direct enqueue unlocked", async () => {
    const acquire = vi.fn<AcquireScheduledRunLock>(() => Promise.resolve(null));
    const run = vi.fn(() => Promise.resolve());
    const { queue } = await startQueue(acquire, run);

    await queue.enqueue("heartbeat", {});
    await queue.close();

    expect(run).toHaveBeenCalledTimes(1);
    expect(acquire).not.toHaveBeenCalled();
  });
});
