import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { runDadTestCli, type DadTestCliIo } from "../dad-test-cli.js";
import { isRecord } from "../parse-guards.js";
import { createFakeNativeBinary } from "../test-support/native-fixture.js";

/**
 * Zero-config onboarding: with no `dads.testing.json` and no `--manifest`,
 * every command infers the manifest `dad-test init` would write and sends it
 * inline, leaving the disk untouched. A named `--manifest` is never replaced.
 */

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

const emptyPlan = {
  schemaVersion: 1,
  scope: { kind: "all", changedPaths: [], fullFallback: false },
  tasks: [],
  issues: [],
  complete: true,
  counts: { run: 0, skipProvenUnaffected: 0 },
};

const apiTestPlan = {
  ...emptyPlan,
  tasks: [{ id: "api:test", decision: "run", reason: "all", confidence: "proven", widened: false, project: "api" }],
  counts: { run: 1, skipProvenUnaffected: 0 },
};

describe("zero-config manifest inference", () => {
  it("plans an npm workspace with an inline inferred manifest and writes nothing", async () => {
    const workspace = npmWorkspace();
    const fixture = createFakeNativeBinary(workspace, planResponse(emptyPlan));
    const harness = createHarness(workspace, fixture.binary);

    expect(await runDadTestCli(["plan", "--all", "--json"], harness.io)).toBe(0);

    expect(harness.stderr()).toBe("");
    const request = readRecord(fixture.readRequest());
    expect(request["manifestPath"]).toBeUndefined();
    expect(taskIds(request)).toEqual(["api:test"]);
    expect(manifestTask(request, "api:test")).toMatchObject({ execution: { executable: "npm", cwd: "packages/api" } });
    expect(existsSync(join(workspace, "dads.testing.json"))).toBe(false);
  });

  it("prints a zero-config notice on stderr in human mode", async () => {
    const workspace = npmWorkspace();
    const fixture = createFakeNativeBinary(workspace, planResponse(emptyPlan));
    const harness = createHarness(workspace, fixture.binary);

    expect(await runDadTestCli(["plan", "--all"], harness.io)).toBe(0);

    expect(harness.stderr()).toContain("no dads.testing.json found; zero-config mode inferred 1 project and 1 task");
    expect(harness.stderr()).toContain("Run 'dad-test init' to persist dads.testing.json for overrides.");
    expect(harness.stdout()).not.toContain("zero-config");
  });

  it("infers pnpm and yarn workspaces through their own package managers", async () => {
    const pnpm = makeWorkspace({ name: "root", private: true });
    writeText(pnpm, "pnpm-workspace.yaml", "packages:\n  - 'libs/*'\n");
    writeText(pnpm, "pnpm-lock.yaml", "lockfileVersion: '9.0'\n");
    writeJson(pnpm, "libs/core/package.json", { name: "core", scripts: { test: "vitest run" } });
    const yarn = makeWorkspace({ name: "root", private: true, workspaces: ["packages/*"] });
    writeText(yarn, "yarn.lock", "");
    writeJson(yarn, "packages/web/package.json", { name: "web", scripts: { lint: "eslint ." } });

    for (const [workspace, taskId, executable] of [
      [pnpm, "core:test", "pnpm"],
      [yarn, "web:lint", "yarn"],
    ] as const) {
      const fixture = createFakeNativeBinary(workspace, planResponse(emptyPlan));
      expect(await runDadTestCli(["plan", "--all", "--json"], createHarness(workspace, fixture.binary).io)).toBe(0);
      const request = readRecord(fixture.readRequest());
      expect(taskIds(request)).toEqual([taskId]);
      expect(manifestTask(request, taskId)).toMatchObject({ execution: { executable } });
    }
  });

  it("infers a single-package Vitest repository", async () => {
    const workspace = makeWorkspace({ name: "solo", scripts: { test: "vitest run" } });
    writeText(workspace, "package-lock.json", "{}\n");
    writeText(workspace, "vitest.config.ts", "export default {};\n");
    const fixture = createFakeNativeBinary(workspace, planResponse(emptyPlan));

    expect(await runDadTestCli(["plan", "--all", "--json"], createHarness(workspace, fixture.binary).io)).toBe(0);

    const request = readRecord(fixture.readRequest());
    expect(taskIds(request)).toEqual(["solo:test"]);
  });

  it("sends the inline manifest with --cache on run", async () => {
    const workspace = npmWorkspace();
    const fixture = createFakeNativeBinary(workspace, {
      schemaVersion: 1,
      ok: true,
      result: {
        operation: "run",
        plan: apiTestPlan,
        run: {
          tasks: [{ id: "api:test", status: "executed", exitCode: 0, durationMs: 1 }],
          counts: { executed: 1, cached: 0, failed: 0, blocked: 0, notApplicable: 0 },
          exitCode: 0,
        },
      },
    });

    expect(
      await runDadTestCli(["run", "--all", "--cache", "--json"], createHarness(workspace, fixture.binary).io),
    ).toBe(0);

    const request = readRecord(fixture.readRequest());
    expect(request["cache"]).toBe(true);
    expect(taskIds(request)).toEqual(["api:test"]);
    expect(existsSync(join(workspace, "dads.testing.json"))).toBe(false);
  });

  it("explains a plan against the inferred manifest", async () => {
    const workspace = npmWorkspace();
    const fixture = createFakeNativeBinary(workspace, planResponse(apiTestPlan));
    const harness = createHarness(workspace, fixture.binary);

    expect(await runDadTestCli(["explain", "--all", "--json"], harness.io)).toBe(0);

    expect(harness.stdout()).toContain('"api:test"');
    expect(taskIds(readRecord(fixture.readRequest()))).toEqual(["api:test"]);
  });

  it("serves hotspots and doctor with the inline manifest", async () => {
    const workspace = npmWorkspace();
    const hotspots = createFakeNativeBinary(workspace, {
      schemaVersion: 1,
      ok: true,
      result: {
        operation: "hotspots",
        plan: emptyPlan,
        hotspots: {
          schemaVersion: 1,
          summary: { totalFiles: 0, totalBarrels: 0, totalProjects: 1, limit: 25, minProjects: 1, barrelsOnly: false },
          files: [],
          projects: [],
        },
      },
    });
    expect(await runDadTestCli(["hotspots", "--json"], createHarness(workspace, hotspots.binary).io)).toBe(0);
    expect(taskIds(readRecord(hotspots.readRequest()))).toEqual(["api:test"]);

    const doctor = createFakeNativeBinary(workspace, {
      schemaVersion: 1,
      ok: true,
      result: {
        operation: "doctor",
        plan: emptyPlan,
        doctor: {
          schemaVersion: 1,
          ok: true,
          counts: {
            projectsChecked: 1,
            testTasksChecked: 1,
            testFilesChecked: 0,
            errors: 0,
            warnings: 0,
            workspaceUncertainties: 0,
          },
          findings: [],
        },
      },
    });
    expect(await runDadTestCli(["doctor", "--json"], createHarness(workspace, doctor.binary).io)).toBe(0);
    expect(taskIds(readRecord(doctor.readRequest()))).toEqual(["api:test"]);
  });

  it("reads an existing dads.testing.json from disk instead of inferring", async () => {
    const workspace = npmWorkspace();
    writeText(workspace, "dads.testing.json", "{}\n");
    const fixture = createFakeNativeBinary(workspace, planResponse(emptyPlan));
    const harness = createHarness(workspace, fixture.binary);

    expect(await runDadTestCli(["plan", "--all"], harness.io)).toBe(0);

    expect(readRecord(fixture.readRequest())["manifest"]).toBeUndefined();
    expect(harness.stderr()).toBe("");
  });

  it("never replaces an explicit --manifest that is missing with inference", async () => {
    const workspace = npmWorkspace();
    const fixture = createFakeNativeBinary(workspace, {
      schemaVersion: 1,
      ok: false,
      error: "Manifest not found: missing.testing.json (manifestPath).",
    });
    const harness = createHarness(workspace, fixture.binary);

    expect(await runDadTestCli(["plan", "--manifest", "missing.testing.json", "--all"], harness.io)).toBe(1);

    const request = readRecord(fixture.readRequest());
    expect(request["manifestPath"]).toBe("missing.testing.json");
    expect(request["manifest"]).toBeUndefined();
    expect(harness.stderr()).toContain("Manifest not found: missing.testing.json");
    expect(harness.stderr()).not.toContain("zero-config");
  });

  it("fails closed with an actionable error when nothing can be inferred", async () => {
    const workspace = makeWorkspace({ name: "empty", scripts: { start: "node server.js" } });
    const fixture = createFakeNativeBinary(workspace, planResponse(emptyPlan));
    const harness = createHarness(workspace, fixture.binary);

    expect(await runDadTestCli(["plan", "--all", "--json"], harness.io)).toBe(1);

    expect(harness.stderr()).toContain(
      "zero-config inference found no runnable test, typecheck, lint, or build scripts",
    );
    expect(harness.stderr()).toContain("dad-test init");
    expect(existsSync(join(workspace, "request.json"))).toBe(false);
  });

  it("refuses Nx workspaces and points at dad-test-nx", async () => {
    const workspace = npmWorkspace();
    writeText(workspace, "nx.json", "{}\n");
    const fixture = createFakeNativeBinary(workspace, planResponse(emptyPlan));
    const harness = createHarness(workspace, fixture.binary);

    expect(await runDadTestCli(["plan", "--all"], harness.io)).toBe(1);

    expect(harness.stderr()).toContain("dad-test-nx");
  });
});

const realBinary = fileURLToPath(new URL("../../../../../target/debug/dad-test", import.meta.url));

describe.skipIf(!existsSync(realBinary))("zero-config against the native engine", () => {
  it("plans, runs, caches, and ranks hotspots with no manifest on disk", async () => {
    const workspace = npmWorkspace();
    writeText(workspace, "packages/api/src/index.ts", "export const value = 1;\n");
    writeText(workspace, ".gitignore", "node_modules/\n");
    gitCommitAll(workspace);
    const cacheDir = join(workspace, ".cache-dir");

    const plan = createHarness(workspace, realBinary);
    expect(await runDadTestCli(["plan", "--all", "--json"], plan.io)).toBe(0);
    expect(plan.stdout()).toContain('"api:test"');

    const first = createHarness(workspace, realBinary);
    expect(await runDadTestCli(["run", "--all", "--cache", "--cache-dir", cacheDir, "--json"], first.io)).toBe(0);
    expect(runCounts(first.stdout())).toMatchObject({ executed: 1 });
    expect(runCounts(first.stdout())["cached"] ?? 0).toBe(0);

    const second = createHarness(workspace, realBinary);
    expect(await runDadTestCli(["run", "--all", "--cache", "--cache-dir", cacheDir, "--json"], second.io)).toBe(0);
    expect(runCounts(second.stdout())).toMatchObject({ cached: 1 });

    const hotspots = createHarness(workspace, realBinary);
    expect(await runDadTestCli(["hotspots", "--json"], hotspots.io)).toBe(0);

    const explicit = createHarness(workspace, realBinary);
    expect(await runDadTestCli(["plan", "--all", "--manifest", "missing.testing.json"], explicit.io)).toBe(1);
    expect(explicit.stderr()).toContain("Manifest not found: missing.testing.json");

    expect(existsSync(join(workspace, "dads.testing.json"))).toBe(false);
  }, 60_000);
});

function planResponse(plan: unknown): unknown {
  return { schemaVersion: 1, ok: true, result: { operation: "plan", plan } };
}

function npmWorkspace(): string {
  const workspace = makeWorkspace({ name: "root", private: true, workspaces: ["packages/*"] });
  writeText(workspace, "package-lock.json", "{}\n");
  writeJson(workspace, "packages/api/package.json", { name: "api", scripts: { test: "node --version" } });
  return workspace;
}

function makeWorkspace(rootPackage: Record<string, unknown>): string {
  const directory = mkdtempSync(join(tmpdir(), "dads-testing-zero-config-"));
  temporaryDirectories.push(directory);
  writeJson(directory, "package.json", rootPackage);
  return directory;
}

function writeJson(root: string, relativePath: string, value: unknown): void {
  writeText(root, relativePath, `${JSON.stringify(value, null, 2)}\n`);
}

function writeText(root: string, relativePath: string, contents: string): void {
  const target = join(root, relativePath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, contents, "utf8");
}

function gitCommitAll(root: string): void {
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["add", "."], { cwd: root });
  execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@e.invalid", "commit", "-qm", "base"], { cwd: root });
}

function readRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error("expected a JSON object");
  return value;
}

function manifestTasks(request: Record<string, unknown>): readonly Record<string, unknown>[] {
  const manifest = readRecord(request["manifest"]);
  const tasks = manifest["tasks"];
  if (!Array.isArray(tasks)) throw new Error("expected an inline manifest with tasks");
  return tasks.map((task: unknown) => readRecord(task));
}

function taskIds(request: Record<string, unknown>): readonly unknown[] {
  return manifestTasks(request).map((task) => task["id"]);
}

function manifestTask(request: Record<string, unknown>, id: string): Record<string, unknown> | undefined {
  return manifestTasks(request).find((task) => task["id"] === id);
}

function runCounts(stdout: string): Record<string, unknown> {
  const envelope = readRecord(JSON.parse(stdout));
  const result = readRecord(envelope["result"]);
  return readRecord(readRecord(result["run"])["counts"]);
}

function createHarness(
  cwd: string,
  nativeBinary: string,
): {
  readonly io: DadTestCliIo;
  readonly stdout: () => string;
  readonly stderr: () => string;
} {
  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];
  return {
    io: {
      cwd,
      env: {},
      stdout: (text) => {
        stdoutChunks.push(text);
      },
      stderr: (text) => {
        stderrChunks.push(text);
      },
      nativeBinary,
    },
    stdout: () => stdoutChunks.join(""),
    stderr: () => stderrChunks.join(""),
  };
}
