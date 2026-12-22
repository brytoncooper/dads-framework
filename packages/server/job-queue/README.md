# @dads-framework/job-queue — background work

`JobQueue`: register typed definitions, start recurring schedules, enqueue
named work, inspect progress, and close on shutdown. Drivers by env:
`in-process` (tests/dev; non-durable) and `bullmq` (Redis; durable retries).
A job parses its payload and calls one mutation — business logic never lives
here. Each application owns a stable queue name. Set worker concurrency and
Redis history bounds explicitly.

## Try it

In a project using Node.js 22 or later, install the example dependencies.

```sh
npm install @dads-framework/job-queue zod@4
npm install -D tsx
```

Save this as `example.mts` and run `npx tsx example.mts`.

<!-- dads:check-example -->

```ts
import { createJobQueue, defineJob } from "@dads-framework/job-queue";
import { z } from "zod";

const queue = createJobQueue(
  { driver: "in-process", queueName: "reports" },
  {
    info: () => undefined,
    error: console.error,
  },
);
queue.register([
  defineJob({
    name: "report-ready",
    payload: z.object({ reportId: z.string() }),
    retry: { attempts: 1, backoffMs: 1 },
    schedules: [],
    run: async ({ reportId }) => {
      console.log(`Report ${reportId} is ready`);
    },
  }),
]);
await queue.start();
try {
  await queue.enqueue("report-ready", { reportId: "daily" });
} finally {
  await queue.close();
}
console.log((await queue.inspect()).counts.completed);
```

The script prints `Report daily is ready` and `1` completed job. The in-process driver finishes accepted work on close and runs without Redis.

The starter creates the in-process queue and closes it when the service scope is disposed. [`apps/kit-workbench/assembly/local-services.ts`](../../../apps/kit-workbench/assembly/local-services.ts)

## Use it

Import `defineJob`, `JobQueue`, and `jobQueueService` from `@dads-framework/job-queue/core` in
features that declare jobs or require a queue service token. The main entry point also
exports `defineJob` and `JobQueue` and provides `createJobQueue` for application wiring.

Install `bullmq@^5.79.3`, choose the `bullmq` driver, and supply `redisUrl`
when jobs must survive a process restart. The driver loads BullMQ on its
first Redis operation.

In tests, import `FakeJobQueue` from `@dads-framework/job-queue/testing`.
Call `runEnqueued()` to run recorded jobs. Custom drivers can use
`JobRegistry` from `@dads-framework/job-queue/core/provider` and verify
their contract with `jobQueueConformance` from
`@dads-framework/job-queue/core/testing`.

## Scheduled runs across replicas

Each process using the in-process driver arms its own timers. Pass
`acquireScheduledRunLock` to `createJobQueue` so replicas do not run a job at
the same time. You supply the shared lock; this package ships none.

```ts
const queue = createJobQueue(
  {
    driver: "in-process",
    queueName: "reports",
    acquireScheduledRunLock: async (jobName, { scheduleId, signal }) => {
      const lease = await locks.tryAcquire(`jobs:${jobName}`, { signal });
      return lease === null ? null : () => lease.release();
    },
  },
  log,
);
```

Here `locks` stands for your application's lock store. The hook returns a
release function, or `null` when another holder has the lock.

| Outcome                   | What the queue does                                   |
| ------------------------- | ----------------------------------------------------- |
| Release function          | Runs the job, then releases, even when the run fails  |
| `null`                    | Skips the tick and logs `job.schedule.skipped_locked` |
| Hook throws or rejects    | Does not run; logs `job.schedule.lock_error`          |
| Release throws or rejects | Logs `job.schedule.unlock_error` and keeps scheduling |
| Hook omitted              | Runs every tick                                       |

Key the lock by `jobName` to serialize a whole job, or by `scheduleId` to let
its schedules run side by side. `signal` aborts when the queue closes or the
same schedule fires again. A hook that waits for a lock must then resolve
`null`, or `close()` keeps waiting.

The lock prevents overlap, not a second run. If one replica finishes and
releases before another replica's timer fires, the second one runs the job too.
Keep scheduled jobs safe to repeat. `enqueue` does not take the lock.

## Disabling scheduled jobs

`disabledJobs` lists job names whose schedules stay unarmed. `parseDisabledJobs`
reads a comma-separated setting, trimming names and dropping empty entries and
repeats. Your application reads the environment variable:

```ts
const queue = createJobQueue(
  { driver: "in-process", queueName: "reports", disabledJobs: parseDisabledJobs(process.env["JOBS_DISABLED"]) },
  log,
);
```

`start()` logs `job.schedule.disabled` for each skipped schedule. A name that
matches no registered job is logged as `job.disabled.unknown` at error level,
so a typo is visible. Enqueuing a disabled job by name still runs it.

## What it refuses to do

The in-process driver keeps jobs and schedules in memory. Persistence and
retries require the BullMQ driver.

The BullMQ driver throws for a non-empty `disabledJobs`, because schedules
already stored in Redis would keep firing. It ignores `acquireScheduledRunLock`:
BullMQ already fires each schedule once across its workers.

## Contract

Register job definitions before `start()`. Job names and schedule IDs
must be unique. Enqueue work by registered name. Queue inspection returns
job and schedule metadata and counts. `createJobQueue` throws for an empty
queue name, a BullMQ configuration without a Redis URL, or a BullMQ
configuration with disabled jobs.
