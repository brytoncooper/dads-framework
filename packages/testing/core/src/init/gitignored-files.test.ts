import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scanWorkspaceLayout } from "./discover-layout.js";
import { withoutGitignoredFiles } from "./gitignored-files.js";
import { expandWorkspaceGlobs } from "./workspace-glob.js";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("gitignored workspace files", () => {
  it("drops files from every ignore source but keeps tracked and new unignored ones", () => {
    const workspaceRoot = makeGitWorkspace({
      ".gitignore": "scratch/\n",
      ".git/info/exclude": "local-only/\n",
      "libs/.gitignore": "wip/\n",
      "scratch/a/project.json": "{}",
      "scratch/forced/project.json": "{}",
      "local-only/project.json": "{}",
      "libs/wip/project.json": "{}",
      "libs/kept/project.json": "{}",
    });
    git(workspaceRoot, ["add", "-f", "scratch/forced/project.json"]);
    write(workspaceRoot, "fresh/project.json", "{}");

    expect(
      withoutGitignoredFiles(workspaceRoot, [
        "scratch/a/project.json",
        "scratch/forced/project.json",
        "local-only/project.json",
        "libs/wip/project.json",
        "libs/kept/project.json",
        "fresh/project.json",
      ]),
    ).toEqual(["scratch/forced/project.json", "libs/kept/project.json", "fresh/project.json"]);
  });

  it("keeps every file outside a Git repository", () => {
    const workspaceRoot = makeTemporaryDirectory();
    write(workspaceRoot, ".gitignore", "scratch/\n");

    expect(withoutGitignoredFiles(workspaceRoot, ["scratch/a/project.json"])).toEqual(["scratch/a/project.json"]);
  });

  it("never selects a workspace package whose package.json Git ignores", () => {
    const workspaceRoot = makeGitWorkspace({
      ".gitignore": "packages/scratch-*/\n",
      "packages/core/package.json": JSON.stringify({ name: "core" }),
      "packages/scratch-copy/package.json": JSON.stringify({ name: "core" }),
      "packages/scratch-broken/package.json": "{ not json",
    });

    expect(expandWorkspaceGlobs(workspaceRoot, ["packages/*"])).toEqual(["packages/core"]);
  });

  it("derives Nx projectFiles without ignored scratch project.json files", () => {
    const workspaceRoot = makeGitWorkspace({
      ".gitignore": ".task-artifacts/\n",
      "libs/core/project.json": JSON.stringify({ name: "core", targets: { test: {} } }),
      ".task-artifacts/run-1/hmi-vscode/project.json": "{ not json",
      ".task-artifacts/run-1/hmi-vscode/libs/core/project.json": JSON.stringify({ name: "core" }),
    });

    const layout = scanWorkspaceLayout(workspaceRoot);

    expect(layout.projectFiles).toEqual(["libs/*/project.json"]);
    expect(layout.projects.map((project) => project.root)).toEqual(["libs/core"]);
  });
});

function makeGitWorkspace(files: Readonly<Record<string, string>>): string {
  const directory = makeTemporaryDirectory();
  git(directory, ["init", "-q"]);
  for (const [relativePath, contents] of Object.entries(files)) {
    write(directory, relativePath, contents);
  }
  return directory;
}

function makeTemporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), "dads-testing-gitignored-"));
  temporaryDirectories.push(directory);
  return directory;
}

function write(directory: string, relativePath: string, contents: string): void {
  const target = join(directory, relativePath);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, contents, "utf8");
}

function git(directory: string, args: readonly string[]): void {
  execFileSync("git", [...args], { cwd: directory, stdio: "ignore" });
}
