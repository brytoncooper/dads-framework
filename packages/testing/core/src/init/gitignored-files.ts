import { spawnSync } from "node:child_process";

/**
 * Drops the workspace-relative files Git ignores (root and nested `.gitignore`,
 * `.git/info/exclude`, the global excludes file), so an untracked scratch
 * folder — agent artifacts, a local clone — never contributes a malformed or
 * duplicate `project.json` / `package.json` to init.
 *
 * Pass file paths, never directories: `git check-ignore` never reports a
 * tracked file, so a manifest force-added inside an ignored folder survives,
 * whereas the folder itself would be reported. Outside a Git repository, or
 * when Git is missing or fails, every file is kept and the callers' built-in
 * skipped directories are the only filter.
 */
export function withoutGitignoredFiles(workspaceRoot: string, files: readonly string[]): readonly string[] {
  if (files.length === 0) return files;
  const ignored = gitignoredFiles(workspaceRoot, files);
  if (ignored.size === 0) return files;
  return files.filter((file) => !ignored.has(file));
}

function gitignoredFiles(workspaceRoot: string, files: readonly string[]): ReadonlySet<string> {
  const result = spawnSync("git", ["check-ignore", "--stdin", "-z"], {
    cwd: workspaceRoot,
    input: files.map((file) => `${file}\0`).join(""),
    encoding: "utf8",
    stdio: ["pipe", "pipe", "ignore"],
    maxBuffer: 256 * 1024 * 1024,
  });
  // Exit 0 = one or more files ignored; 1 = none; anything else = Git cannot answer.
  if (result.error !== undefined || result.status !== 0) return new Set();
  return new Set(result.stdout.split("\0").filter((file) => file.length > 0));
}
