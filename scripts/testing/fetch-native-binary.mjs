#!/usr/bin/env node
/**
 * Fetches only the platform-matching `@dads-framework/testing-native-*` binary
 * directly from npm (no `node_modules` install required) for lightweight CI
 * planning jobs.
 *
 * Usage:
 *   node scripts/testing/fetch-native-binary.mjs --version 0.7.0 --out /tmp/dad-test
 */
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";

const platformPackages = {
  "darwin/arm64": { pkg: "@dads-framework/testing-native-darwin-arm64", bin: "bin/dad-test" },
  "darwin/x64": { pkg: "@dads-framework/testing-native-darwin-x64", bin: "bin/dad-test" },
  "linux/arm64/glibc": { pkg: "@dads-framework/testing-native-linux-arm64-gnu", bin: "bin/dad-test" },
  "linux/arm64/musl": { pkg: "@dads-framework/testing-native-linux-arm64-musl", bin: "bin/dad-test" },
  "linux/x64/glibc": { pkg: "@dads-framework/testing-native-linux-x64-gnu", bin: "bin/dad-test" },
  "linux/x64/musl": { pkg: "@dads-framework/testing-native-linux-x64-musl", bin: "bin/dad-test" },
  "win32/x64": { pkg: "@dads-framework/testing-native-win32-x64", bin: "bin/dad-test.exe" },
};

/**
 * Mirrors `detectNativeLibc` in the testing facade: the report's glibc runtime
 * wins, then a musl loader among loaded shared objects, then the loader on disk.
 */
function detectLinuxLibc() {
  let report;
  try {
    report = process.report.getReport();
  } catch {
    report = undefined;
  }
  if (typeof report?.header?.glibcVersionRuntime === "string") return "glibc";
  const sharedObjects = Array.isArray(report?.sharedObjects) ? report.sharedObjects : [];
  if (sharedObjects.some((path) => typeof path === "string" && isMuslLibraryPath(path))) return "musl";
  try {
    if (readdirSync("/lib").some((entry) => entry.startsWith("ld-musl-") && entry.endsWith(".so.1"))) return "musl";
  } catch {
    // No /lib directory leaves the libc unknown.
  }
  return "unknown";
}

function isMuslLibraryPath(path) {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return name.startsWith("ld-musl-") || name.startsWith("libc.musl-");
}

function platformKey() {
  if (process.platform !== "linux") return `${process.platform}/${process.arch}`;
  const libc = detectLinuxLibc();
  if (libc === "unknown") {
    throw new Error(
      `Unable to detect the Linux libc for ${process.arch}; native binaries are published for glibc and musl only.`,
    );
  }
  return `linux/${process.arch}/${libc}`;
}

function parseArgs(argv) {
  let version = "latest";
  let out = resolve(process.cwd(), process.platform === "win32" ? "dad-test.exe" : "dad-test");
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--version" && argv[i + 1]) {
      version = argv[i + 1];
      i += 1;
    } else if (argv[i] === "--out" && argv[i + 1]) {
      out = resolve(argv[i + 1]);
      i += 1;
    }
  }
  return { version, out };
}

function main() {
  const { version, out } = parseArgs(process.argv.slice(2));
  const key = platformKey();
  const entry = platformPackages[key];
  if (!entry) {
    throw new Error(`Unsupported platform/arch for native binary download: ${key}`);
  }
  const spec = `${entry.pkg}@${version}`;
  const scratch = mkdtempSync(join(tmpdir(), "dad-test-fetch-"));
  try {
    const tarballName = execFileSync("npm", ["pack", spec, "--silent"], {
      cwd: scratch,
      encoding: "utf8",
    })
      .trim()
      .split(/\r?\n/)
      .at(-1);
    if (!tarballName) {
      throw new Error(`npm pack ${spec} produced no tarball name.`);
    }
    execFileSync("tar", ["-xzf", tarballName], { cwd: scratch });
    const extractedBinary = join(scratch, "package", entry.bin);
    if (!existsSync(extractedBinary)) {
      throw new Error(`Expected binary at ${extractedBinary} inside ${spec}.`);
    }
    copyFileSync(extractedBinary, out);
    if (process.platform !== "win32") chmodSync(out, 0o755);
    process.stdout.write(`${out}\n`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

main();
