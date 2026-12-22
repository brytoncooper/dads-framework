import type { DiagnosticsReporter } from "@dads-framework/core/runtime/diagnostics";
import { BullMqJobQueue } from "./bullmq-job-queue.js";
import { InProcessJobQueue } from "./in-process-job-queue.js";
import type { JobLog, JobQueue } from "../core/index.js";
import type { AcquireScheduledRunLock } from "./scheduled-run-lock.js";

export type CreateJobQueueOptions = {
  /** Stable application namespace; different applications use different queues. */
  readonly queueName: string;
  /** "in-process" (tests, container-free dev) or "bullmq" (compose, prod). */
  readonly driver: "in-process" | "bullmq";
  /** required when driver is "bullmq" */
  readonly redisUrl?: string;
  /** Explicit worker bound (process-discipline bar). */
  readonly concurrency?: number;
  /**
   * Where a permanently failed job goes besides its log line.
   * Only the LAST attempt is reported; a retry is not a fault yet.
   */
  readonly diagnostics?: DiagnosticsReporter;
  /**
   * Jobs whose schedules stay unarmed; enqueuing one still runs it. In-process
   * only: the bullmq driver refuses a non-empty list.
   */
  readonly disabledJobs?: readonly string[];
  /**
   * Taken before each scheduled run so replicas do not overlap. In-process only:
   * BullMQ already fires each schedule once across workers, and ignores this.
   */
  readonly acquireScheduledRunLock?: AcquireScheduledRunLock;
};

/**
 * Pick the in-process or BullMQ driver from JOBS_DRIVER. The driver is an
 * env decision, never a code one.
 */
export function createJobQueue(options: CreateJobQueueOptions, log: JobLog): JobQueue {
  if (options.queueName.trim().length === 0) {
    throw new Error("Job queue name must not be empty");
  }
  if (options.driver === "bullmq") {
    if (!options.redisUrl) {
      throw new Error("JOBS_DRIVER=bullmq requires REDIS_URL");
    }
    if (options.disabledJobs !== undefined && options.disabledJobs.length > 0) {
      throw new Error("disabledJobs (JOBS_DISABLED) is supported by the in-process driver only");
    }
    return new BullMqJobQueue(options.redisUrl, log, options.queueName, options.concurrency ?? 5, options.diagnostics);
  }
  return new InProcessJobQueue(log, options.queueName, {
    disabledJobs: options.disabledJobs,
    acquireScheduledRunLock: options.acquireScheduledRunLock,
  });
}
