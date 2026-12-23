import console from "node:console";
import { basename } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { URL, fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { createNpmRunner, npmErrorCode } from "./pinned-npm.mjs";
import { RELEASE_WORKFLOW, releasePackageNames, repositorySlug } from "./release-subjects.mjs";
import { normalizeReleaseScope } from "./release-version.mjs";

const workflowFile = basename(RELEASE_WORKFLOW);
export const RELEASE_ENVIRONMENT = "release";

/** Matches the `publish` job in `release-artifacts.yml`, which binds the protected `release` environment. */
export function trustArguments(name, repository) {
  return [
    "trust",
    "github",
    name,
    `--file=${workflowFile}`,
    `--repository=${repository}`,
    `--environment=${RELEASE_ENVIRONMENT}`,
    "--allow-publish",
    "--yes",
  ];
}

/** `npm trust list --json` prints one JSON object per publisher, not an array, and nothing for none. */
export function parseTrustList(stdout) {
  return JSON.parse(`[${stdout.trim().replaceAll(/^\}\s*^\{/gm, "},{")}]`);
}

function isReleasePublisher(publisher, repository) {
  return (
    publisher.type === "github" &&
    publisher.file === workflowFile &&
    publisher.repository === repository &&
    publisher.environment === RELEASE_ENVIRONMENT &&
    publisher.permissions?.includes("createPackage") === true
  );
}

/**
 * npm opens its 2FA page only when it owns the terminal, which it does not when
 * its JSON is captured. So a refused read is repeated once in the open, where
 * the maintainer can also skip further challenges for five minutes.
 */
async function listPublishers(npm, name, log) {
  const args = ["trust", "list", name];
  let result = await npm([...args, "--json"]);
  if (result.status !== 0 && npmErrorCode(result) === "EOTP") {
    log('Approve the npm 2FA challenge and select "skip two-factor authentication for the next 5 minutes".');
    const challenge = await npm(args, { inherit: true });
    if (challenge.status !== 0) throw new Error("npm two-factor authentication did not complete.");
    result = await npm([...args, "--json"]);
  }
  if (result.status === 0) return parseTrustList(result.stdout);
  const code = npmErrorCode(result);
  // npm refuses to create a publisher for a package that does not exist, so a miss is safe to try.
  if (code === "E404") return [];
  if (code === "EOTP") {
    throw new Error("npm still asks for 2FA. Run this again and select the five-minute skip on npm's page.");
  }
  throw new Error(`Could not read trusted publishers for ${name} (${code}). Check "npm whoami" and package access.`);
}

/** Registers missing publishers. It never replaces one: the maintainer revokes and re-runs. */
export async function configureTrust({ names, repository, npm, delayMs, dryRun, wait = delay, log = console.log }) {
  let called = false;
  const pacedNpm = async (args, options) => {
    if (called && !dryRun) await wait(delayMs);
    called = true;
    return npm(args, options);
  };
  const outcome = { created: [], existing: [], conflicts: [] };
  for (const name of names) {
    if (!dryRun) {
      const publishers = await listPublishers(pacedNpm, name, log);
      const match = publishers.find((publisher) => isReleasePublisher(publisher, repository));
      if (match) {
        log(`skip ${name}: already trusted (id ${match.id})`);
        outcome.existing.push(name);
        continue;
      }
      if (publishers.length > 0) {
        log(`conflict ${name}: has other trusted publishers (${publishers.map(({ id }) => id).join(", ")})`);
        outcome.conflicts.push(name);
        continue;
      }
    }
    const args = trustArguments(name, repository);
    const { status } = await pacedNpm(dryRun ? [...args, "--dry-run"] : args, { inherit: true });
    if (status !== 0) throw new Error(`npm trust failed for ${name}. Fix the cause and re-run to resume.`);
    outcome.created.push(name);
  }
  return outcome;
}

export function parseTrustArgs(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      "dry-run": { type: "boolean", default: false },
      scope: { type: "string", default: "all" },
      "delay-ms": { type: "string", default: "2000" },
    },
  });
  const [npmInstall, ...extra] = positionals;
  if (!npmInstall || extra.length > 0 || !/^\d+$/.test(values["delay-ms"])) {
    throw new Error(
      "Usage: configure-npm-trust.mjs <npm-install-dir> [--scope all|framework|testing] [--delay-ms 2000] [--dry-run]",
    );
  }
  return {
    npmInstall,
    dryRun: values["dry-run"],
    scope: normalizeReleaseScope(values.scope),
    delayMs: Number(values["delay-ms"]),
  };
}

async function main() {
  const { npmInstall, dryRun, scope, delayMs } = parseTrustArgs(process.argv.slice(2));
  if (!dryRun && !(process.stdin.isTTY && process.stdout.isTTY)) {
    throw new Error("Run this in an interactive terminal so npm can ask for two-factor authentication.");
  }
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const names = [...releasePackageNames(root, scope)].sort();
  const repository = repositorySlug(root);
  const { created, existing, conflicts } = await configureTrust({
    names,
    repository,
    npm: createNpmRunner(npmInstall),
    delayMs,
    dryRun,
  });
  if (dryRun) {
    console.log(`Dry run: npm accepted the settings for ${created.length} packages. Nothing was read or changed.`);
    return;
  }
  console.log(`Created ${created.length}, already trusted ${existing.length}, conflicts ${conflicts.length}.`);
  if (existing.length > 0) {
    console.log("npm does not report expiry. A publisher unused for two days has expired: revoke it and re-run.");
  }
  if (existing.length + conflicts.length > 0) {
    console.log("To replace a publisher: npm trust revoke <package> --id=<id>");
  }
  if (conflicts.length > 0) {
    process.exitCode = 1;
    return;
  }
  console.log(
    `Within two days, publish with:\n  gh workflow run ${workflowFile} --repo ${repository} --ref main -f scope=${scope} -f publish=true`,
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
