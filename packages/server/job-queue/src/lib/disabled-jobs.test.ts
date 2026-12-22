/**
 * Disabled jobs are never armed, a misspelt name is reported, and the
 * comma-separated setting parses forgivingly.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { parseDisabledJobs } from "./disabled-jobs.js";
import { InProcessJobQueue } from "./in-process-job-queue.js";
import { defineJob, intervalSchedule } from "../core/index.js";

const scheduledJob = (name: string, run: () => Promise<void>) =>
  defineJob({
    name,
    payload: z.strictObject({}),
    retry: { attempts: 1, backoffMs: 1 },
    schedules: [intervalSchedule({ id: `${name}.every-second`, everyMs: 1_000, payload: {} })],
    run,
  });

describe("InProcessJobQueue disabled jobs", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("skips disabled schedules, keeps the others, and reports unknown names", async () => {
    vi.useFakeTimers();
    const info: object[] = [];
    const error: object[] = [];
    const queue = new InProcessJobQueue(
      { info: (entry) => info.push(entry), error: (entry) => error.push(entry) },
      "dads-api",
      { disabledJobs: ["off", "misspelt"] },
    );
    const off = vi.fn(() => Promise.resolve());
    const on = vi.fn(() => Promise.resolve());
    queue.register([scheduledJob("off", off), scheduledJob("on", on)]);

    await queue.start();
    await vi.advanceTimersByTimeAsync(3_000);

    expect(off).not.toHaveBeenCalled();
    expect(on).toHaveBeenCalledTimes(3);
    expect((await queue.inspect()).schedules.map((schedule) => schedule.jobName)).toEqual(["on"]);
    expect(info).toContainEqual({ event: "job.schedule.disabled", jobName: "off", scheduleId: "off.every-second" });
    expect(error).toEqual([{ event: "job.disabled.unknown", jobName: "misspelt" }]);

    await queue.enqueue("off", {});
    await queue.close();
    expect(off).toHaveBeenCalledTimes(1);
  });
});

describe("parseDisabledJobs", () => {
  it.each([
    [undefined, []],
    ["", []],
    ["  ", []],
    [",,", []],
    ["one", ["one"]],
    [" one , two ,", ["one", "two"]],
    ["one,two,one, two", ["one", "two"]],
  ])("reads %j", (value, expected) => {
    expect(parseDisabledJobs(value)).toEqual(expected);
  });
});
