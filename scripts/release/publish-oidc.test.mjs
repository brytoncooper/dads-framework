import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import { publishEnvironment, publishRelease } from "./publish-oidc.mjs";

const PROVENANCE = { provenance: { predicateType: "https://slsa.dev/provenance/v1" } };
const E404 = { status: 1, stdout: JSON.stringify({ error: { code: "E404" } }) };

function entry(name, wave, version = "1.0.0") {
  const filename = `${name}-${version}.tgz`;
  return { name, version, wave, filename, integrity: `sha512-${name}`, provenance: `${filename}.sigstore.json` };
}

function served(name, dist = {}) {
  return { status: 0, stdout: JSON.stringify({ integrity: `sha512-${name}`, attestations: PROVENANCE, ...dist }) };
}

/**
 * A registry with scripted answers. `views[name]` lists successive `npm view`
 * results and its last one repeats; without a script, a package is absent until
 * it is published.
 */
function fakeNpm({ views = {}, publishStatus = {} } = {}) {
  const calls = [];
  const published = new Set();
  const npm = (args, options) => {
    calls.push({ args, options });
    if (args[0] === "publish") {
      const name = args[1].slice("./".length, args[1].lastIndexOf("-"));
      published.add(name);
      return { status: publishStatus[name] ?? 0, stdout: "" };
    }
    const name = args[1].slice(0, args[1].lastIndexOf("@"));
    const script = views[name];
    if (script) return script.length > 1 ? script.shift() : script[0];
    return published.has(name) ? served(name) : E404;
  };
  const order = () => calls.map(({ args }) => `${args[0]} ${args[1]}`);
  const publishes = () => order().filter((call) => call.startsWith("publish"));
  return { npm, calls, order, publishes };
}

function release(packages, npm, options = {}) {
  const waits = [];
  const lines = [];
  const outcome = publishRelease({
    packages,
    npm,
    wait: async (milliseconds) => void waits.push(milliseconds),
    log: (line) => lines.push(line),
    ...options,
  });
  return { outcome, waits, lines };
}

test("publishes in ascending waves and confirms each wave before the next", async () => {
  const registry = fakeNpm();
  const packages = [entry("app", 3), entry("core", 1), entry("http", 2), entry("ui", 1)];
  const { outcome, waits } = release(packages, registry.npm);
  assert.deepEqual(await outcome, { published: 4, pending: 4, skipped: 0 });
  assert.deepEqual(registry.order().slice(4), [
    "publish ./core-1.0.0.tgz",
    "publish ./ui-1.0.0.tgz",
    "view core@1.0.0",
    "view ui@1.0.0",
    "publish ./http-1.0.0.tgz",
    "view http@1.0.0",
    "publish ./app-1.0.0.tgz",
    "view app@1.0.0",
  ]);
  assert.deepEqual(waits, []);
});

test("publishes the signed tarball with its own provenance bundle", async () => {
  const registry = fakeNpm();
  await release([entry("core", 1)], registry.npm).outcome;
  const { args } = registry.calls.find((call) => call.args[0] === "publish");
  assert.deepEqual(args, [
    "publish",
    "./core-1.0.0.tgz",
    "--provenance-file=./core-1.0.0.tgz.sigstore.json",
    "--access=public",
    "--tag=latest",
    "--ignore-scripts",
  ]);
});

test("a re-run skips exact matches and publishes only what is missing", async () => {
  const registry = fakeNpm({ views: { core: [served("core")] } });
  const { outcome, lines } = release([entry("core", 1), entry("http", 2)], registry.npm);
  assert.deepEqual(await outcome, { published: 1, pending: 1, skipped: 1 });
  assert.deepEqual(registry.publishes(), ["publish ./http-1.0.0.tgz"]);
  assert.match(lines[0], /^skip core@1\.0\.0/);
});

test("any conflict or unreadable answer stops the release before the first publish", async () => {
  for (const [answer, message] of [
    [served("app", { integrity: "sha512-other" }), /app@1\.0\.0: published sha512-other/],
    [served("app", { attestations: undefined }), /app@1\.0\.0: published without provenance/],
    [{ status: 0, stdout: "" }, /did not return JSON/],
    [{ status: 0, stdout: "{}" }, /returned no integrity/],
    [{ status: 1, stdout: JSON.stringify({ error: { code: "E500" } }) }, /npm view failed \(E500\)/],
    [{ status: 1, stdout: "" }, /npm view failed \(exit 1\)/],
  ]) {
    const registry = fakeNpm({ views: { app: [answer] } });
    await assert.rejects(release([entry("core", 1), entry("app", 2)], registry.npm).outcome, message);
    assert.deepEqual(registry.publishes(), []);
  }
});

test("waits for a new version and its attestations to propagate", async () => {
  const registry = fakeNpm({
    views: { core: [E404, E404, served("core", { attestations: undefined }), served("core")] },
  });
  const { outcome, waits } = release([entry("core", 1)], registry.npm);
  assert.equal((await outcome).published, 1);
  assert.deepEqual(waits, [2_000, 5_000]);
});

test("an unconfirmed or altered publish blocks the next wave", async () => {
  const unconfirmed = fakeNpm({ views: { core: [E404] } });
  const packages = [entry("core", 1), entry("http", 2)];
  await assert.rejects(release(packages, unconfirmed.npm).outcome, /could not be confirmed/);
  assert.deepEqual(unconfirmed.publishes(), ["publish ./core-1.0.0.tgz"]);

  const altered = fakeNpm({ views: { core: [E404, served("core", { integrity: "sha512-other" })] } });
  const { outcome, waits } = release(packages, altered.npm);
  await assert.rejects(outcome, /published sha512-other/);
  assert.deepEqual(waits, []);
});

test("a failed npm publish stops the release unless npm serves the exact version", async () => {
  const packages = [entry("core", 1), entry("http", 2)];
  const refused = fakeNpm({ views: { core: [E404] }, publishStatus: { core: 1 } });
  await assert.rejects(release(packages, refused.npm).outcome, /npm publish failed for core@1\.0\.0 \(exit 1\)/);
  assert.deepEqual(refused.publishes(), ["publish ./core-1.0.0.tgz"]);

  const lostResponse = fakeNpm({ publishStatus: { core: 1 } });
  assert.equal((await release(packages, lostResponse.npm).outcome).published, 2);
});

test("dry-run reads the registry and never publishes", async () => {
  const registry = fakeNpm({ views: { core: [served("core")] } });
  const { outcome, lines } = release([entry("core", 1), entry("http", 2)], registry.npm, { dryRun: true });
  assert.deepEqual(await outcome, { published: 0, pending: 1, skipped: 1 });
  assert.deepEqual(registry.publishes(), []);
  assert.equal(lines.at(-1), "would publish http@1.0.0 (wave 2)");
});

test("refuses a prerelease or an entry without a wave before reading the registry", async () => {
  const registry = fakeNpm();
  await assert.rejects(release([entry("core", 1, "1.0.0-rc.1")], registry.npm).outcome, /is a prerelease/);
  await assert.rejects(release([entry("core", undefined)], registry.npm).outcome, /no dependency wave/);
  assert.deepEqual(registry.calls, []);
});

test("drops tokens and npm config that would override the GitHub identity", () => {
  assert.deepEqual(
    publishEnvironment({
      PATH: "/bin",
      ACTIONS_ID_TOKEN_REQUEST_URL: "https://example.test",
      NODE_AUTH_TOKEN: "x",
      NPM_TOKEN: "x",
      NPM_ID_TOKEN: "x",
      npm_config_provenance: "true",
      NPM_CONFIG_USERCONFIG: "x",
    }),
    { PATH: "/bin", ACTIONS_ID_TOKEN_REQUEST_URL: "https://example.test" },
  );
});

test("refuses to publish outside the main-branch workflow", () => {
  const script = fileURLToPath(new URL("./publish-oidc.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [script, "release", "npm"], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, GITHUB_ACTIONS: "true", GITHUB_REF: "refs/heads/feature" },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /requires the main-branch GitHub workflow/);
});
