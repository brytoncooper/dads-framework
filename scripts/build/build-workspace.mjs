// Builds the workspace with `tsc -b` and copies package source/vendor assets
// (such as `@dads-framework/ui`'s stylesheets and `pdf.worker.min.mjs`, and the
// script `@dads-framework/postgres` spawns) into `dist/` so no build, lint,
// typecheck, or verify step leaves a partial `dist/`.
import { spawnSync } from "node:child_process";
import process from "node:process";

const STEPS = [
  ["node_modules/typescript-native/bin/tsc", "-b", "--pretty", "false"],
  ["scripts/build/copy-source-assets.mjs", "packages/web/ui", "packages/server/postgres"],
];

for (const args of STEPS) {
  const result = spawnSync(process.execPath, args, { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
