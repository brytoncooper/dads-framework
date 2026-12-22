import { describe, expect, it } from "vitest";
import type { TestingPlanResult, TestingRunResult, TestingTaskDecision } from "../testing-api.js";
import { renderRunSummary } from "./run-summary.js";

const passingRun: TestingRunResult = {
  tasks: [],
  counts: { executed: 2, failed: 0, blocked: 0, notApplicable: 0, cached: 1 },
  exitCode: 0,
};

function widenedTask(id: string, issueIndexes: readonly number[]): TestingTaskDecision {
  return {
    id,
    decision: "run",
    reason: "widened",
    confidence: "uncertain",
    widened: true,
    causes: issueIndexes.map((index) => ({ kind: "issue", index })),
  };
}

function planWith(tasks: readonly TestingTaskDecision[], issues: TestingPlanResult["issues"]): TestingPlanResult {
  return {
    schemaVersion: 1,
    scope: { kind: "working-tree", changedPaths: [], fullFallback: false },
    tasks,
    issues,
    complete: true,
    counts: { run: tasks.length, skipProvenUnaffected: 0 },
  };
}

function wideningLine(plan: TestingPlanResult): string | undefined {
  return renderRunSummary(plan, passingRun).split("\n")[1];
}

describe("renderRunSummary", () => {
  it("names the issue cited by the most widened tasks, not the first one emitted", () => {
    const plan = planWith(
      [widenedTask("a:test", [0]), widenedTask("b:test", [1]), widenedTask("c:test", [1])],
      [
        { code: "first-issue", message: "cited once", path: "a.ts" },
        { code: "second-issue", message: "cited twice", path: "b.ts", line: 3 },
      ],
    );
    expect(wideningLine(plan)).toBe("Widening: 3 tasks widened · top: b.ts:3 second-issue — cited twice");
    expect(renderRunSummary(plan, passingRun).split("\n")[0]).toBe("Ran 3/3 tasks · Skipped 0 (proven) · 1 cached");
  });

  it("counts the test files served from their own receipts", () => {
    const countsLine = (cachedFiles: number): string | undefined =>
      renderRunSummary(planWith([], []), {
        ...passingRun,
        counts: { ...passingRun.counts, cachedFiles },
      }).split("\n")[0];
    expect(countsLine(1)).toBe("Ran 0/0 tasks · Skipped 0 (proven) · 1 cached · 1 test file cached");
    expect(countsLine(2)).toBe("Ran 0/0 tasks · Skipped 0 (proven) · 1 cached · 2 test files cached");
  });

  it("falls back to the first non-informational issue when no widened task cites one", () => {
    const plan = planWith(
      [widenedTask("a:test", [])],
      [
        { code: "graph-module-parsed", message: "informational" },
        { code: "unknown-changed-path", message: "nobody owns docs/x.md" },
      ],
    );
    expect(wideningLine(plan)).toBe("Widening: 1 task widened · top: unknown-changed-path — nobody owns docs/x.md");
  });

  it("states the widened count alone when the plan carries no explaining issue", () => {
    expect(wideningLine(planWith([widenedTask("a:test", [4])], []))).toBe("Widening: 1 task widened");
  });

  it("reports seconds for short recorded savings and nothing for a partly skipped project", () => {
    const plan: TestingPlanResult = {
      ...planWith([], []),
      tasks: [
        {
          id: "a:lint",
          project: "a",
          decision: "skip-proven-unaffected",
          reason: "p",
          confidence: "proven",
          widened: false,
        },
        {
          id: "b:lint",
          project: "b",
          decision: "skip-proven-unaffected",
          reason: "p",
          confidence: "proven",
          widened: false,
        },
        { id: "b:test", project: "b", decision: "run", reason: "changed", confidence: "proven", widened: false },
      ],
      counts: { run: 1, skipProvenUnaffected: 2 },
    };
    expect(renderRunSummary(plan, passingRun, { a: 12_400, b: 600_000 }).split("\n")[0]).toBe(
      "Ran 1/3 tasks · Skipped 2 (proven) · 1 cached · Saved ~12s",
    );
  });
});
