import assert from "node:assert/strict";
import { test } from "node:test";
import { configureTrust, parseTrustArgs, parseTrustList, trustArguments } from "./configure-npm-trust.mjs";

const repository = "brytoncooper/dads-framework";
const trusted = {
  id: "trusted-1",
  type: "github",
  file: "release-artifacts.yml",
  repository,
  environment: "release",
  permissions: ["createPackage"],
};
const EOTP = { status: 1, stdout: JSON.stringify({ error: { code: "EOTP" } }) };

function listed(...publishers) {
  return { status: 0, stdout: publishers.map((publisher) => `${JSON.stringify(publisher, null, 2)}\n`).join("\n") };
}

/** Answers `npm trust list <name> --json` from `lists`; every other call succeeds. */
function fakeNpm(lists = {}) {
  const calls = [];
  const npm = (args, options) => {
    calls.push({ args, options });
    if (args[1] !== "list" || !args.includes("--json")) return { status: 0, stdout: "" };
    const answers = lists[args[2]] ?? [listed()];
    return answers.length > 1 ? answers.shift() : answers[0];
  };
  const creations = () => calls.filter(({ args }) => args[1] === "github").map(({ args }) => args);
  return { npm, calls, creations };
}

function configure(names, npm, options = {}) {
  const waits = [];
  const outcome = configureTrust({
    names,
    repository,
    npm,
    delayMs: 2000,
    dryRun: false,
    wait: async (milliseconds) => void waits.push(milliseconds),
    log: () => {},
    ...options,
  });
  return { outcome, waits };
}

test("trusts the release workflow by filename, for publishing, bound to the release environment", () => {
  assert.deepEqual(trustArguments("@dads-framework/core", repository), [
    "trust",
    "github",
    "@dads-framework/core",
    "--file=release-artifacts.yml",
    "--repository=brytoncooper/dads-framework",
    "--environment=release",
    "--allow-publish",
    "--yes",
  ]);
});

test("reads npm's concatenated JSON listing", () => {
  assert.deepEqual(parseTrustList(""), []);
  assert.deepEqual(parseTrustList(`\n${listed(trusted).stdout}\n`), [trusted]);
  assert.deepEqual(parseTrustList(listed(trusted, { id: "2", type: "gitlab" }).stdout), [
    trusted,
    { id: "2", type: "gitlab" },
  ]);
});

test("creates missing publishers, skips matching ones, and paces every npm call", async () => {
  const registry = fakeNpm({ b: [listed(trusted)] });
  const { outcome, waits } = configure(["a", "b", "c"], registry.npm);
  assert.deepEqual(await outcome, { created: ["a", "c"], existing: ["b"], conflicts: [] });
  assert.deepEqual(registry.creations(), [trustArguments("a", repository), trustArguments("c", repository)]);
  assert.deepEqual(waits, Array(registry.calls.length - 1).fill(2000));
});

test("reports a different publisher as a conflict and never replaces it", async () => {
  for (const difference of [
    { type: "gitlab" },
    { file: "other.yml" },
    { repository: "someone/else" },
    { environment: undefined },
    { environment: "staging" },
    { permissions: ["createStagedPackage"] },
  ]) {
    const registry = fakeNpm({ a: [listed({ ...trusted, ...difference })] });
    const { outcome } = configure(["a", "b"], registry.npm);
    assert.deepEqual(await outcome, { created: ["b"], existing: [], conflicts: ["a"] });
  }
});

test("completes one interactive 2FA challenge, then reads the listing again", async () => {
  const registry = fakeNpm({ a: [EOTP, listed()] });
  assert.deepEqual((await configure(["a"], registry.npm).outcome).created, ["a"]);
  assert.deepEqual(
    registry.calls.map(({ args, options }) => [args.slice(0, 4).join(" "), options?.inherit === true]),
    [
      ["trust list a --json", false],
      ["trust list a", true],
      ["trust list a --json", false],
      ["trust github a --file=release-artifacts.yml", true],
    ],
  );
});

test("stops when 2FA is not skipped or the listing cannot be read", async () => {
  const challenged = fakeNpm({ a: [EOTP] });
  await assert.rejects(configure(["a"], challenged.npm).outcome, /five-minute skip/);
  const denied = fakeNpm({ a: [{ status: 1, stdout: JSON.stringify({ error: { code: "E403" } }) }] });
  await assert.rejects(configure(["a"], denied.npm).outcome, /Could not read trusted publishers for a \(E403\)/);
  assert.deepEqual([...challenged.creations(), ...denied.creations()], []);
});

test("stops at the first failed creation", async () => {
  const calls = [];
  const npm = (args) => {
    calls.push(args);
    return { status: args[1] === "github" ? 1 : 0, stdout: "" };
  };
  await assert.rejects(configure(["a", "b"], npm).outcome, /npm trust failed for a/);
  assert.equal(calls.length, 2);
});

test("dry-run asks npm only to validate the settings", async () => {
  const registry = fakeNpm();
  const { outcome, waits } = configure(["a", "b"], registry.npm, { dryRun: true });
  assert.deepEqual((await outcome).created, ["a", "b"]);
  assert.ok(registry.calls.every(({ args }) => args[1] === "github" && args.at(-1) === "--dry-run"));
  assert.deepEqual(waits, []);
});

test("parses the scope, delay, and dry-run options", () => {
  assert.deepEqual(parseTrustArgs(["npm"]), { npmInstall: "npm", dryRun: false, scope: "all", delayMs: 2000 });
  assert.deepEqual(parseTrustArgs(["npm", "--scope", "framework", "--delay-ms", "0", "--dry-run"]), {
    npmInstall: "npm",
    dryRun: true,
    scope: "framework",
    delayMs: 0,
  });
  assert.throws(() => parseTrustArgs([]), /Usage/);
  assert.throws(() => parseTrustArgs(["npm", "--delay-ms", "soon"]), /Usage/);
  assert.throws(() => parseTrustArgs(["npm", "--scope", "nightly"]), /Unsupported release scope/);
});
