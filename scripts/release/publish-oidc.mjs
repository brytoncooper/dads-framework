import { spawnSync } from "node:child_process";
import console from "node:console";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { URL, fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { createNpmRunner, npmErrorCode } from "./pinned-npm.mjs";

const SLSA_PROVENANCE = "https://slsa.dev/provenance/v1";
/** Waits between reads of a version npm has just accepted: about four minutes in all. */
const PROPAGATION_DELAYS_MS = [2_000, 5_000, 10_000, 20_000, 30_000, 60_000, 60_000, 60_000];
/** Any of these would replace the GitHub identity or change how npm publishes. */
const OVERRIDING_ENVIRONMENT = /^(?:node_auth_token|npm_token|npm_id_token|npm_config_.*)$/i;

/** Compares one manifest entry with what the registry serves for that exact version. */
function readRegistry(npm, entry) {
  const result = npm(["view", `${entry.name}@${entry.version}`, "dist", "--prefer-online", "--json"]);
  if (result.status !== 0) {
    const code = npmErrorCode(result);
    return code === "E404" ? { state: "absent" } : { state: "unreadable", detail: `npm view failed (${code})` };
  }
  let dist;
  try {
    dist = JSON.parse(result.stdout);
  } catch {
    return { state: "unreadable", detail: "npm view did not return JSON" };
  }
  if (typeof dist?.integrity !== "string") return { state: "unreadable", detail: "npm view returned no integrity" };
  if (dist.integrity !== entry.integrity) {
    return { state: "different", detail: `published ${dist.integrity}, but the release has ${entry.integrity}` };
  }
  if (dist.attestations?.provenance?.predicateType !== SLSA_PROVENANCE) {
    return { state: "unattested", detail: "published without provenance attestations" };
  }
  return { state: "published" };
}

function label(entry) {
  return `${entry.name}@${entry.version}`;
}

function wavesOf(packages) {
  const waves = new Map();
  for (const entry of packages) {
    if (!Number.isInteger(entry.wave) || entry.wave < 1) throw new Error(`${label(entry)} has no dependency wave.`);
    // Every publish moves the "latest" tag, which must never name a prerelease.
    if (entry.version.split("+")[0].includes("-")) throw new Error(`${label(entry)} is a prerelease.`);
    waves.set(entry.wave, [...(waves.get(entry.wave) ?? []), entry]);
  }
  return [...waves].sort(([left], [right]) => left - right);
}

/** Reads every package first, so a conflict stops the release before anything is published. */
function findPending(npm, packages, log) {
  const pending = new Set();
  const problems = [];
  for (const entry of packages) {
    const { state, detail } = readRegistry(npm, entry);
    if (state === "absent") pending.add(entry);
    else if (state === "published") log(`skip ${label(entry)}: already published with matching integrity`);
    else problems.push(`${label(entry)}: ${detail}`);
  }
  if (problems.length > 0) {
    throw new Error(`Nothing was published in this run. Resolve these registry checks first:\n${problems.join("\n")}`);
  }
  return pending;
}

function publish(npm, entry, log) {
  const { status } = npm(
    [
      "publish",
      `./${entry.filename}`,
      // The bundle the signing job made for these bytes; npm rejects it alongside --provenance.
      `--provenance-file=./${entry.provenance}`,
      "--access=public",
      "--tag=latest",
      "--ignore-scripts",
    ],
    { inherit: true },
  );
  if (status === 0) return;
  // The registry can accept a version and still lose the response.
  if (readRegistry(npm, entry).state !== "published") {
    throw new Error(
      `npm publish failed for ${label(entry)} (exit ${status}). For ENEEDAUTH, E401, E403 or E404, check that its trusted publisher exists and has not expired (scripts/release/configure-npm-trust.mjs).`,
    );
  }
  log(`npm reported a failure, but ${label(entry)} is published with matching integrity`);
}

async function confirm(npm, entry, wait) {
  for (const milliseconds of [0, ...PROPAGATION_DELAYS_MS]) {
    if (milliseconds > 0) await wait(milliseconds);
    const { state, detail } = readRegistry(npm, entry);
    if (state === "published") return;
    if (state === "different") throw new Error(`${label(entry)}: ${detail}`);
  }
  throw new Error(`${label(entry)} was sent to npm but could not be confirmed there. Re-run this job to resume.`);
}

/** Publishes wave by wave; a wave starts only after npm serves everything it depends on. */
export async function publishRelease({ packages, npm, dryRun = false, wait = delay, log = console.log }) {
  const waves = wavesOf(packages);
  const pending = findPending(npm, waves.map(([, entries]) => entries).flat(), log);
  for (const [wave, entries] of waves) {
    const missing = entries.filter((entry) => pending.has(entry));
    for (const entry of missing) {
      log(`${dryRun ? "would publish" : "publish"} ${label(entry)} (wave ${wave})`);
      if (!dryRun) publish(npm, entry, log);
    }
    if (dryRun) continue;
    for (const entry of missing) await confirm(npm, entry, wait);
  }
  return { published: dryRun ? 0 : pending.size, pending: pending.size, skipped: packages.length - pending.size };
}

export function publishEnvironment(env) {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !OVERRIDING_ENVIRONMENT.test(key)));
}

function requireTrustedWorkflow(env) {
  if (
    env.GITHUB_ACTIONS !== "true" ||
    env.GITHUB_REF !== "refs/heads/main" ||
    !env.ACTIONS_ID_TOKEN_REQUEST_URL ||
    !env.ACTIONS_ID_TOKEN_REQUEST_TOKEN
  ) {
    throw new Error("Publishing requires the main-branch GitHub workflow with OIDC access. Use --dry-run elsewhere.");
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { "dry-run": { type: "boolean", default: false } },
  });
  const [releaseDirectory, npmInstall, ...extra] = positionals;
  if (!releaseDirectory || !npmInstall || extra.length > 0) {
    throw new Error("Usage: publish-oidc.mjs <release-dir> <npm-install-dir> [--dry-run]");
  }
  const dryRun = values["dry-run"];
  if (!dryRun) requireTrustedWorkflow(process.env);
  const directory = resolve(releaseDirectory);
  const npm = createNpmRunner(npmInstall, { cwd: directory, env: publishEnvironment(process.env) });

  const signer = fileURLToPath(new URL("./sign-release.mjs", import.meta.url));
  const verified = spawnSync(process.execPath, [signer, "verify", directory, npmInstall], { stdio: "inherit" });
  if (verified.status !== 0) throw new Error("The release did not verify. Nothing was published.");

  const { packages } = JSON.parse(readFileSync(join(directory, "release.json"), "utf8"));
  const { published, pending, skipped } = await publishRelease({ packages, npm, dryRun });
  console.log(
    dryRun
      ? `Dry run: ${pending} packages would be published and ${skipped} skipped.`
      : `Published ${published} packages and skipped ${skipped}.`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
