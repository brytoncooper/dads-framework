import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { defaultTestingManifestFileName, type TestingManifest } from "../testing-manifest.js";
import { checkTestingManifest } from "./check-testing-manifest.js";
import { detectWorkspace, type PackageManager, type WorkspacePatternSource } from "./detect-workspace.js";
import { inferDadsAppManifest } from "./infer-dads-app.js";
import { inferTestingManifest } from "./infer-testing-manifest.js";
import { readWorkspacePackages } from "./package-inventory.js";

/**
 * Zero-config mode: the manifest `dad-test init` would write, synthesized in
 * memory for a workspace that has no `dads.testing.json`. Nothing is written
 * to disk; a workspace that wants overrides persists the same manifest with
 * `dad-test init`. Every refusal here is one `init` would also make, so the
 * inferred manifest is never something `init` could not have produced.
 */

export type ZeroConfigManifest = {
  readonly manifest: TestingManifest;
  readonly packageManager: PackageManager;
  readonly patternSource: WorkspacePatternSource;
};

export function inferZeroConfigManifest(workspaceRoot: string): ZeroConfigManifest {
  const root = resolve(workspaceRoot);
  if (existsSync(join(root, "nx.json"))) {
    throw new Error(
      `No ${defaultTestingManifestFileName} found and zero-config inference does not cover Nx workspaces. Use 'dad-test-nx plan', 'dad-test-nx run', or 'dad-test-nx diagnose' instead.`,
    );
  }
  const workspace = detectWorkspace(root);
  const packages = readWorkspacePackages(root, workspace.packageDirectories);
  const inferred = inferDadsAppManifest(root, workspace, packages) ?? inferTestingManifest(workspace, packages);
  if (inferred.manifest === undefined) {
    throw new Error(
      `No ${defaultTestingManifestFileName} found and zero-config inference found no runnable test, typecheck, lint, or build scripts in ${root}. Add a "test" script (for example "vitest run") to package.json, or run 'dad-test init' and declare tasks in ${defaultTestingManifestFileName}.`,
    );
  }
  const structuralMessages = checkTestingManifest(inferred.manifest);
  if (structuralMessages.length > 0) {
    throw new Error(
      `No ${defaultTestingManifestFileName} found and the zero-config manifest inferred for this workspace is invalid: ${structuralMessages.join(" ")} Run 'dad-test init' to inspect the inference report.`,
    );
  }
  return {
    manifest: inferred.manifest,
    packageManager: workspace.packageManager,
    patternSource: workspace.patternSource,
  };
}
