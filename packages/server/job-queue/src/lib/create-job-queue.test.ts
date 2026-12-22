/**
 * createJobQueue picks the driver and returns the JobQueue seam (including
 * close). Other shared-dependency factories are proven in their own libs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { defineJob, intervalSchedule } from "../core/index.js";
import { createJobQueue } from "./create-job-queue.js";
import { InProcessJobQueue } from "./in-process-job-queue.js";

const log = { info: vi.fn(), error: vi.fn() };

describe("createJobQueue", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 0 });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns an in-process queue whose close resolves", async () => {
    const jobs = createJobQueue({ driver: "in-process", queueName: "dads-api" }, log);
    expect(jobs).toBeInstanceOf(InProcessJobQueue);
    await expect(jobs.inspect()).resolves.toMatchObject({
      queueName: "dads-api",
    });
    await expect(jobs.close()).resolves.toBeUndefined();
  });

  it("forwards disabledJobs and acquireScheduledRunLock to the in-process driver", async () => {
    const acquire = vi.fn(() => Promise.resolve(() => Promise.resolve()));
    const enabledRun = vi.fn(() => Promise.resolve());
    const disabledRun = vi.fn(() => Promise.resolve());
    const jobs = createJobQueue(
      {
        driver: "in-process",
        queueName: "dads-api",
        disabledJobs: ["paused"],
        acquireScheduledRunLock: acquire,
      },
      log,
    );
    jobs.register([
      defineJob({
        name: "active",
        payload: z.strictObject({}),
        retry: { attempts: 1, backoffMs: 1 },
        schedules: [intervalSchedule({ id: "active.tick", everyMs: 1_000, payload: {} })],
        run: enabledRun,
      }),
      defineJob({
        name: "paused",
        payload: z.strictObject({}),
        retry: { attempts: 1, backoffMs: 1 },
        schedules: [intervalSchedule({ id: "paused.tick", everyMs: 1_000, payload: {} })],
        run: disabledRun,
      }),
    ]);
    await jobs.start();
    await vi.advanceTimersByTimeAsync(1_000);
    await jobs.close();

    expect(acquire).toHaveBeenCalledTimes(1);
    expect(acquire).toHaveBeenCalledWith("active", expect.objectContaining({ scheduleId: "active.tick" }));
    expect(enabledRun).toHaveBeenCalledTimes(1);
    expect(disabledRun).not.toHaveBeenCalled();
  });

  it("refuses disabled jobs on bullmq rather than leaving them scheduled", () => {
    const bullmq = { driver: "bullmq", queueName: "dads-api", redisUrl: "redis://localhost:6379" } as const;
    expect(() => createJobQueue({ ...bullmq, disabledJobs: ["heartbeat"] }, log)).toThrow(/in-process driver only/);
    expect(() => createJobQueue({ ...bullmq, disabledJobs: [] }, log)).not.toThrow();
  });

  it("fails loudly when bullmq is selected without a redis url", () => {
    expect(() => createJobQueue({ driver: "bullmq", queueName: "dads-api" }, log)).toThrow(/REDIS_URL/);
  });
});
