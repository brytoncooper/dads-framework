import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { TestingCacheDiffResult, TestingTaskCacheKey } from "../cache-key-types.js";
import { runDadTestCli, type DadTestCliIo } from "../dad-test-cli.js";
import { createFakeNativeBinary } from "../test-support/native-fixture.js";
import { renderCacheDiff } from "./cache-diff.js";
import { renderCacheKeys } from "./cache-key-report.js";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

const emptyPlan = {
  schemaVersion: 1,
  scope: { kind: "cache-diff", changedPaths: [], fullFallback: false },
  tasks: [],
  issues: [],
  complete: true,
  counts: { run: 0, skipProvenUnaffected: 0 },
};

const manifest = {
  schemaVersion: 1,
  workspace: { root: ".", fullFallback: { taskIds: ["app:test"] } },
  projects: [{ id: "app", root: "app", fallbackDependencies: [] }],
  tasks: [
    {
      id: "app:test",
      project: "app",
      kind: "test",
      execution: { executable: "true", args: [] },
      dependsOn: [],
      impact: { mode: "reachability", paths: [] },
    },
  ],
};

const baseCommit = "a".repeat(40);
const headCommit = "b".repeat(40);

const lockfileDiff: TestingCacheDiffResult = {
  schemaVersion: 1,
  taskId: "app:test",
  base: { reference: "main", commit: baseCommit, cacheable: true, key: "1".repeat(64) },
  head: { reference: headCommit, commit: headCommit, cacheable: true, key: "2".repeat(64) },
  identical: false,
  components: [
    {
      component: "lockfilePackages",
      baseDigest: "3".repeat(64),
      headDigest: "4".repeat(64),
      entries: [
        {
          name: "node_modules/left",
          change: "changed",
          baseDigest: "5".repeat(64),
          headDigest: "6".repeat(64),
          baseValue: "1.0.0",
          headValue: "2.0.0",
        },
        { name: "node_modules/deep", change: "added", headDigest: "7".repeat(64), headValue: "1.1.0" },
      ],
    },
    {
      component: "sourceFiles",
      baseDigest: "8".repeat(64),
      headDigest: "9".repeat(64),
      entries: [
        { name: "app/a.ts", change: "changed", baseDigest: "c".repeat(64), headDigest: "d".repeat(64) },
        { name: "app/b.ts", change: "removed", baseDigest: "e".repeat(64) },
      ],
    },
  ],
  notes: ["Commits are compared without generated files."],
};

describe("dad-test cache-diff", () => {
  it("sends one cache-diff request and writes the comparison in the JSON envelope", async () => {
    const harness = createHarness({ operation: "cache-diff", plan: emptyPlan, cacheDiff: lockfileDiff });

    const exitCode = await runDadTestCli(
      ["cache-diff", "--task", "app:test", "--base", "main", "--head", headCommit, "--json"],
      harness.io,
    );

    expect(harness.stderr()).toBe("");
    expect(exitCode).toBe(0);
    expect(harness.stdout()).toBe(`${JSON.stringify({ schemaVersion: 1, ok: true, result: lockfileDiff })}\n`);
    expect(harness.readRequest()).toEqual({
      schemaVersion: 1,
      operation: "cache-diff",
      workspaceRoot: harness.io.cwd,
      all: false,
      taskIds: ["app:test"],
      base: "main",
      head: headCommit,
    });
  });

  it("omits head from the request when the working tree is the other side", async () => {
    const harness = createHarness({ operation: "cache-diff", plan: emptyPlan, cacheDiff: lockfileDiff });

    await runDadTestCli(["cache-diff", "--task", "app:test", "--base", "main", "--json"], harness.io);

    expect(harness.readRequest()).not.toHaveProperty("head");
  });

  it.each([
    [["cache-diff", "--base", "main"], "cache-diff requires --task <id>."],
    [["cache-diff", "--task", "app:test"], "cache-diff requires --base <sha>."],
  ])("refuses %j", async (argv, message) => {
    const harness = createHarness({ operation: "cache-diff", plan: emptyPlan, cacheDiff: lockfileDiff });

    expect(await runDadTestCli(argv, harness.io)).toBe(1);
    expect(harness.stdout()).toBe("");
    expect(harness.stderr()).toBe(`dad-test: ${message}\n`);
  });

  it("refuses a response that carries no comparison", async () => {
    const harness = createHarness({ operation: "cache-diff", plan: emptyPlan });

    expect(await runDadTestCli(["cache-diff", "--task", "app:test", "--base", "main"], harness.io)).toBe(1);
    expect(harness.stderr()).toContain("cache-diff response without a comparison");
  });
});

describe("renderCacheDiff", () => {
  it("names each differing component and entry, preferring readable values to digests", () => {
    expect(renderCacheDiff(lockfileDiff)).toBe(
      [
        "cache-diff app:test: main (aaaaaaaaaaaa) -> bbbbbbbbbbbb",
        "  key: 111111111111 -> 222222222222",
        "",
        "The receipt keys differ in 2 components:",
        "",
        "lockfilePackages  333333333333 -> 444444444444",
        "  changed    node_modules/left  1.0.0 -> 2.0.0",
        "  added      node_modules/deep  (none) -> 1.1.0",
        "",
        "sourceFiles  888888888888 -> 999999999999",
        "  changed    app/a.ts  cccccccccccc -> dddddddddddd",
        "  removed    app/b.ts",
        "",
        "note: Commits are compared without generated files.",
        "",
      ].join("\n"),
    );
  });

  it("says when the keys are identical", () => {
    const key = "1".repeat(64);
    const rendered = renderCacheDiff({
      schemaVersion: 1,
      taskId: "app:test",
      base: { reference: "main", commit: baseCommit, cacheable: true, key },
      head: { cacheable: true, key },
      identical: true,
      components: [],
    });

    expect(rendered).toContain("main (aaaaaaaaaaaa) -> working tree");
    expect(rendered).toContain("The receipt keys are identical");
  });

  it("never calls two missing keys identical", () => {
    const rendered = renderCacheDiff({
      ...lockfileDiff,
      base: { reference: "main", commit: baseCommit, cacheable: false },
      components: [],
    });

    expect(rendered).toContain("key: (none) -> 222222222222");
    expect(rendered).toContain("The receipt keys cannot be compared.");
  });
});

describe("dad-test explain --explain-cache-key", () => {
  const component = { digest: "f".repeat(64), entries: [{ name: "fingerprint", digest: "0".repeat(64) }] };
  const cacheKey: TestingTaskCacheKey = {
    taskId: "app:test",
    cacheable: true,
    key: "1".repeat(64),
    breakdown: {
      runtime: component,
      taskCommand: component,
      env: component,
      manifestSlice: component,
      tsconfigOptions: component,
      tsconfigPaths: component,
      lockfilePackages: component,
      sourceFiles: component,
      impactFiles: component,
      extraFiles: component,
      selectedFiles: component,
    },
  };
  const uncacheable: TestingTaskCacheKey = { taskId: "lib:test", cacheable: false };

  it("asks for cache keys in the same plan request and adds them to the explanation", async () => {
    const harness = createHarness({ operation: "plan", plan: emptyPlan, cacheKeys: [cacheKey] });

    const exitCode = await runDadTestCli(["explain", "--explain-cache-key", "--json"], harness.io);

    expect(harness.stderr()).toBe("");
    expect(exitCode).toBe(0);
    expect(harness.readRequest()).toMatchObject({ operation: "plan", explainCacheKeys: true });
    expect(JSON.parse(harness.stdout())).toMatchObject({ ok: true, result: { cacheKeys: [cacheKey] } });
  });

  it("leaves the request and the explanation alone without the flag", async () => {
    const harness = createHarness({ operation: "plan", plan: emptyPlan });

    await runDadTestCli(["explain", "--json"], harness.io);

    expect(harness.readRequest()).not.toHaveProperty("explainCacheKeys");
    expect(harness.stdout()).not.toContain("cacheKeys");
  });

  it("renders one line per component and says why a task has no key", () => {
    const rendered = renderCacheKeys([cacheKey, uncacheable]);

    expect(rendered).toContain(`  app:test: ${"1".repeat(64)}\n    runtime           ffffffffffff  1 entry\n`);
    expect(rendered).toContain("  lib:test: not cacheable, so it always runs\n");
  });
});

function createHarness(result: unknown): {
  readonly io: DadTestCliIo;
  readonly stdout: () => string;
  readonly stderr: () => string;
  readonly readRequest: () => unknown;
} {
  const cwd = mkdtempSync(join(tmpdir(), "dads-cache-diff-"));
  temporaryDirectories.push(cwd);
  writeFileSync(join(cwd, "dads.testing.json"), JSON.stringify(manifest), "utf8");
  const fixture = createFakeNativeBinary(cwd, { schemaVersion: 1, ok: true, result });
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    io: {
      cwd,
      env: {},
      stdout: (text) => stdout.push(text),
      stderr: (text) => stderr.push(text),
      nativeBinary: fixture.binary,
    },
    stdout: () => stdout.join(""),
    stderr: () => stderr.join(""),
    readRequest: fixture.readRequest,
  };
}
