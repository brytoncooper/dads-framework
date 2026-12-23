import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";

const PINNED_NPM_VERSION = "11.21.2";
const REGISTRY = "https://registry.npmjs.org/";

/** Release tooling reads npm internals and new commands, so it accepts one exact version. */
export function pinnedNpmRoot(directory) {
  const root = resolve(directory);
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  if (manifest.name !== "npm" || manifest.version !== PINNED_NPM_VERSION) {
    throw new Error(`Use the pinned official npm@${PINNED_NPM_VERSION} distribution.`);
  }
  return root;
}

/**
 * Runs the pinned npm against the public registry. `inherit` hands npm the
 * terminal, which it needs to show progress or open a 2FA challenge; otherwise
 * its output is captured for the caller to read.
 */
export function createNpmRunner(directory, { cwd, env = process.env } = {}) {
  const cli = join(pinnedNpmRoot(directory), "bin", "npm-cli.js");
  return (args, { inherit = false } = {}) => {
    const result = spawnSync(process.execPath, [cli, ...args, `--registry=${REGISTRY}`], {
      cwd,
      env,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      stdio: inherit ? "inherit" : ["ignore", "pipe", "pipe"],
    });
    if (result.error) throw result.error;
    return { status: result.status, stdout: result.stdout ?? "" };
  };
}

/** The error code npm prints on stdout when a `--json` command fails. */
export function npmErrorCode({ status, stdout }) {
  try {
    const code = JSON.parse(stdout)?.error?.code;
    if (typeof code === "string") return code;
  } catch {
    // npm died before it could print JSON; the exit status is all there is.
  }
  return `exit ${status}`;
}
