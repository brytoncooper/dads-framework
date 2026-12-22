import { formatIssueLocation, issueSeverity } from "../plan-issues.js";
import type { TestingPlanIssue, TestingPlanResult, TestingRunResult, TestingTaskDecision } from "../testing-api.js";

/** The longest issue message the widening line quotes before it is cut short. */
const MAXIMUM_MESSAGE_LENGTH = 100;

/**
 * Renders the three-line human summary `dad-test run` prints without `--json`:
 * what ran and what was proven skippable, the top widening culprit, and where
 * to look next. The human format is not a contract; `--json` is.
 *
 * `recordedProjectDurationsMs` holds only durations a `--weights` file recorded
 * as `durationMs`. Time saved is printed from those alone and never estimated.
 */
export function renderRunSummary(
  plan: TestingPlanResult,
  run: TestingRunResult,
  recordedProjectDurationsMs: Readonly<Record<string, number>> = {},
): string {
  const widenedTasks = plan.tasks.filter((task) => task.widened);
  return [
    renderCountsLine(plan, run, recordedProjectDurationsMs),
    renderWideningLine(plan, widenedTasks),
    renderNextStepsLine(widenedTasks),
  ]
    .map((line) => `${line}\n`)
    .join("");
}

function renderCountsLine(
  plan: TestingPlanResult,
  run: TestingRunResult,
  recordedProjectDurationsMs: Readonly<Record<string, number>>,
): string {
  const total = plan.counts.run + plan.counts.skipProvenUnaffected;
  const parts = [
    `Ran ${String(plan.counts.run)}/${String(total)} tasks`,
    `Skipped ${String(plan.counts.skipProvenUnaffected)} (proven)`,
  ];
  const cached = run.counts.cached ?? 0;
  if (cached > 0) parts.push(`${String(cached)} cached`);
  const cachedFiles = run.counts.cachedFiles ?? 0;
  if (cachedFiles > 0) parts.push(`${String(cachedFiles)} test file${cachedFiles === 1 ? "" : "s"} cached`);
  if (run.counts.failed > 0) parts.push(`${String(run.counts.failed)} failed`);
  if (run.counts.blocked > 0) parts.push(`${String(run.counts.blocked)} blocked`);
  const savedMs = recordedSavedMilliseconds(plan.tasks, recordedProjectDurationsMs);
  if (savedMs > 0) parts.push(`Saved ${formatDuration(savedMs)}`);
  return parts.join(" · ");
}

/**
 * Sums the recorded duration of every project whose planned tasks were all
 * skipped as proven unaffected. A project with any task still running saved
 * nothing that can be claimed, and a project without a recorded duration adds
 * nothing.
 */
function recordedSavedMilliseconds(
  tasks: readonly TestingTaskDecision[],
  recordedProjectDurationsMs: Readonly<Record<string, number>>,
): number {
  let savedMs = 0;
  for (const [project, durationMs] of Object.entries(recordedProjectDurationsMs)) {
    const projectTasks = tasks.filter((task) => task.project === project);
    if (projectTasks.length === 0) continue;
    if (projectTasks.every((task) => task.decision === "skip-proven-unaffected")) {
      savedMs += durationMs;
    }
  }
  return savedMs;
}

function formatDuration(milliseconds: number): string {
  if (milliseconds >= 60_000) return `~${String(Math.round(milliseconds / 60_000))}m`;
  return `~${String(Math.max(1, Math.round(milliseconds / 1000)))}s`;
}

function renderWideningLine(plan: TestingPlanResult, widenedTasks: readonly TestingTaskDecision[]): string {
  if (widenedTasks.length === 0) return "Widening: none (100% proven skips)";
  const head = `Widening: ${String(widenedTasks.length)} task${widenedTasks.length === 1 ? "" : "s"} widened`;
  const culprit = topWideningIssue(plan.issues, widenedTasks);
  return culprit === undefined ? head : `${head} · top: ${describeIssue(culprit)}`;
}

/**
 * The issue the most widened tasks cite as a cause, falling back to the first
 * non-informational issue when no widened task cites one. Ties keep the issue
 * the engine emitted first.
 */
function topWideningIssue(
  issues: readonly TestingPlanIssue[],
  widenedTasks: readonly TestingTaskDecision[],
): TestingPlanIssue | undefined {
  const citations = countIssueCitations(issues, widenedTasks);
  const [mostCited] = [...citations].sort(([leftIndex, left], [rightIndex, right]) =>
    right === left ? leftIndex - rightIndex : right - left,
  );
  if (mostCited !== undefined) return issues[mostCited[0]];
  return issues.find((issue) => issueSeverity(issue) !== "info");
}

/** How many widened tasks cite each issue index that exists in the plan. */
function countIssueCitations(
  issues: readonly TestingPlanIssue[],
  widenedTasks: readonly TestingTaskDecision[],
): Map<number, number> {
  const citations = new Map<number, number>();
  for (const task of widenedTasks) {
    for (const cause of task.causes ?? []) {
      if (cause.kind !== "issue" || issues[cause.index] === undefined) continue;
      citations.set(cause.index, (citations.get(cause.index) ?? 0) + 1);
    }
  }
  return citations;
}

function describeIssue(issue: TestingPlanIssue): string {
  const location = formatIssueLocation(issue);
  const message =
    issue.message.length > MAXIMUM_MESSAGE_LENGTH
      ? `${issue.message.slice(0, MAXIMUM_MESSAGE_LENGTH - 1)}…`
      : issue.message;
  return `${location === undefined ? "" : `${location} `}${issue.code} — ${message}`;
}

function renderNextStepsLine(widenedTasks: readonly TestingTaskDecision[]): string {
  const whyTarget = widenedTasks[0]?.id ?? "<task>";
  return `Next: dad-test explain --why ${whyTarget} · dad-test hotspots · dad-test run --verify-shadow`;
}
