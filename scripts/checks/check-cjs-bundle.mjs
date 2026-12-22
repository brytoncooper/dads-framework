#!/usr/bin/env node
/**
 * Boot smoke check for CommonJS bundles. A consumer may bundle a published
 * package with `esbuild --format=cjs`, where `import.meta` is empty and an
 * optional peer may not be installed. Each public export of the built runtime
 * packages is bundled that way into a temporary folder and run with `node`, so
 * a top-level `createRequire(import.meta.url)` or a static import of an
 * optional SDK fails here instead of at a consumer's boot.
 *
 * `--workspace <name>` (repeatable) checks only those packages. Without it,
 * every built server, core, client and documents package is checked, and
 * {@link REQUIRED_PACKAGE} must be built. Testing exports are not boot
 * surfaces and are skipped.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { build } from "esbuild";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const REQUIRED_PACKAGE = "@dads-framework/object-storage";
const SINGLE_PACKAGE_FOLDERS = ["packages/core", "packages/client", "packages/documents"];
const PACKAGE_GROUP_FOLDER = "packages/server";
/**
 * Left out of every bundle, so the run sees them as not installed. A native
 * peer cannot be inlined into a bundle at all.
 */
const EXTERNAL = ["@aws-sdk/*", "@napi-rs/canvas", "*.node"];
const BOOT_TIMEOUT_MS = 60_000;

/** The runtime packages under `root`, as `{ name, folder, exports }`. */
export function runtimePackages(root) {
  const group = join(root, PACKAGE_GROUP_FOLDER);
  const grouped = existsSync(group) ? readdirSync(group).map((name) => join(group, name)) : [];
  const folders = [...SINGLE_PACKAGE_FOLDERS.map((folder) => join(root, folder)), ...grouped];
  return folders.filter((folder) => existsSync(join(folder, "package.json"))).map(readPackage);
}

function readPackage(folder) {
  const manifest = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
  return { name: String(manifest.name), folder, exports: manifest.exports ?? {} };
}

/** The package's public JavaScript exports, as `{ specifier, file }`; testing surfaces left out. */
export function bootTargets({ name, folder, exports }) {
  return Object.entries(exports).flatMap(([subpath, target]) => {
    const file = typeof target === "string" ? target : target?.default;
    if (typeof file !== "string" || !file.endsWith(".js")) return [];
    if (subpath.split("/").includes("testing")) return [];
    return [{ specifier: name + subpath.slice(1), file: join(folder, file) }];
  });
}

/** Bundles `entry` as CommonJS and runs it; null when it boots, else why it did not. */
export async function bootFailure(entry) {
  const folder = mkdtempSync(join(tmpdir(), "cjs-bundle-"));
  try {
    const bundle = join(folder, "bundle.cjs");
    try {
      await build({
        entryPoints: [entry],
        outfile: bundle,
        bundle: true,
        format: "cjs",
        platform: "node",
        external: EXTERNAL,
        logLevel: "silent",
      });
    } catch (error) {
      return `bundling failed: ${error instanceof Error ? error.message : String(error)}`;
    }
    return runFailure(bundle, folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Runs from the temporary folder, with no `NODE_PATH`, so externals do not resolve. */
function runFailure(bundle, folder) {
  const env = { ...process.env };
  delete env.NODE_PATH;
  const ran = spawnSync(process.execPath, [bundle], { cwd: folder, env, encoding: "utf8", timeout: BOOT_TIMEOUT_MS });
  if (ran.status === 0) return null;
  return `boot failed (${ran.error?.message ?? `exit ${String(ran.status)}`}):\n${ran.stderr}`;
}

/** The packages to check, or the reason the check cannot run. */
export function selectPackages(packages, requested) {
  const wanted = requested.length > 0 ? requested : [REQUIRED_PACKAGE];
  for (const name of wanted) {
    const found = packages.find((candidate) => candidate.name === name);
    if (found === undefined) return { problem: `${name} is not a server, core, client or documents package` };
    if (!isBuilt(found)) return { problem: `${name} is not built (no dist/); build it first` };
  }
  const selected = packages.filter(
    (candidate) => isBuilt(candidate) && (requested.length === 0 || requested.includes(candidate.name)),
  );
  return { selected };
}

function isBuilt({ folder }) {
  return existsSync(join(folder, "dist"));
}

async function main(argv) {
  const { values } = parseArgs({ args: argv, options: { workspace: { type: "string", multiple: true } } });
  const { problem, selected } = selectPackages(runtimePackages(ROOT), values.workspace ?? []);
  if (problem !== undefined) {
    process.stderr.write(`check-cjs-bundle: ${problem}\n`);
    return 1;
  }
  let checked = 0;
  let failed = 0;
  for (const { specifier, file } of selected.flatMap(bootTargets)) {
    const failure = await bootFailure(file);
    checked += 1;
    if (failure === null) continue;
    failed += 1;
    process.stderr.write(`check-cjs-bundle: ${specifier} ${failure}\n`);
  }
  process.stdout.write(`check-cjs-bundle: ${String(checked)} exports checked, ${String(failed)} failed\n`);
  return failed === 0 && checked > 0 ? 0 : 1;
}

const invokedPath = process.argv[1] === undefined ? undefined : realpathSync(process.argv[1]);

if (invokedPath === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
