/** The switch that stops named jobs from being scheduled. */
import type { JobDefinition, JobLog } from "../core/index.js";

/**
 * Read a comma-separated list such as `JOBS_DISABLED`. Names are trimmed,
 * empty entries and repeats are dropped, and unset means none.
 */
export function parseDisabledJobs(envValue: string | undefined): readonly string[] {
  const names = (envValue ?? "")
    .split(",")
    .map((jobName) => jobName.trim())
    .filter((jobName) => jobName.length > 0);
  return [...new Set(names)];
}

/** A misspelt name would otherwise switch nothing off, silently. */
export function reportUnknownDisabledJobs(
  log: JobLog,
  disabledJobs: ReadonlySet<string>,
  definitions: readonly JobDefinition[],
): void {
  const registered = new Set(definitions.map((definition) => definition.name));
  for (const jobName of disabledJobs) {
    if (!registered.has(jobName)) {
      log.error({ event: "job.disabled.unknown", jobName }, "disabled job is not registered; nothing was disabled");
    }
  }
}
