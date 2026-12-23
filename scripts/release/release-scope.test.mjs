import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import { parsePackPreflightArgs } from "./pack-preflight.mjs";
import { RELEASE_WORKFLOW, releasePackageNames, releaseSubjects, repositorySlug } from "./release-subjects.mjs";
import { testingSourceSteps } from "./verify-testing-source.mjs";
import {
  TESTING_COMPANION_PACKAGES,
  expectedPackageVersion,
  isTestingReleasePackage,
  normalizeReleaseScope,
  releaseVersion,
  testingReleaseVersion,
} from "./release-version.mjs";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

function createFakeTarball(outputDir, filename, manifest) {
  const stage = mkdtempSync(join(tmpdir(), "dads-release-tar-"));
  try {
    const pkgDir = join(stage, "package");
    mkdirSync(pkgDir, { recursive: true });
    writeFileSync(join(pkgDir, "package.json"), JSON.stringify(manifest, null, 2) + "\n");
    execFileSync("tar", ["-czf", join(outputDir, filename), "-C", stage, "package"]);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

test("testing release version is decoupled from root framework version", (context) => {
  const root = mkdtempSync(join(tmpdir(), "dads-release-version-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "package.json"), JSON.stringify({ version: "0.6.5" }));
  mkdirSync(join(root, "packages", "testing", "core"), { recursive: true });
  writeFileSync(
    join(root, "packages", "testing", "core", "package.json"),
    JSON.stringify({ name: "@dads-framework/testing", version: "0.7.0" }),
  );

  assert.equal(releaseVersion(root), "0.6.5");
  assert.equal(testingReleaseVersion(root), "0.7.0");
  assert.equal(isTestingReleasePackage("@dads-framework/testing"), true);
  assert.equal(isTestingReleasePackage("@dads-framework/testing-native-linux-x64-gnu"), true);
  for (const companion of TESTING_COMPANION_PACKAGES) {
    assert.equal(isTestingReleasePackage(companion), true);
    assert.equal(expectedPackageVersion(root, companion), "0.7.0");
  }
  assert.equal(isTestingReleasePackage("@dads-framework/toolbox"), false);
  assert.equal(expectedPackageVersion(root, "@dads-framework/testing"), "0.7.0");
  assert.equal(expectedPackageVersion(root, "@dads-framework/testing-native-darwin-arm64"), "0.7.0");
  assert.equal(expectedPackageVersion(root, "@dads-framework/toolbox"), "0.6.5");
  assert.equal(normalizeReleaseScope(undefined), "all");
  assert.equal(normalizeReleaseScope("testing"), "testing");
  assert.equal(normalizeReleaseScope("framework"), "framework");
  assert.throws(() => normalizeReleaseScope("nightly"), /Unsupported release scope/);
});

test("framework and testing scopes split the full inventory without overlap", () => {
  const all = releasePackageNames(repoRoot, "all");
  const framework = releasePackageNames(repoRoot, "framework");
  const testing = releasePackageNames(repoRoot, "testing");
  assert.deepEqual([all.size, framework.size, testing.size], [31, 18, 13]);
  assert.deepEqual([...framework, ...testing].sort(), [...all].sort());
  assert.ok([...framework].every((name) => !isTestingReleasePackage(name)));
});

test("releaseSubjects supports framework scope and rejects a testing tarball in it", (context) => {
  const tarDir = mkdtempSync(join(tmpdir(), "dads-framework-subjects-"));
  context.after(() => rmSync(tarDir, { recursive: true, force: true }));
  const version = releaseVersion(repoRoot);
  const repository = { type: "git", url: `git+https://github.com/${repositorySlug(repoRoot)}.git` };
  const pack = (name, fields = {}) =>
    createFakeTarball(tarDir, `${name.replace("@", "").replace("/", "-")}-${version}.tgz`, {
      name,
      version,
      repository,
      ...fields,
    });
  const names = [...releasePackageNames(repoRoot, "framework")];
  for (const name of names) pack(name);
  pack("@dads-framework/toolbox", {
    dependencies: { "@dads-framework/access": version, "@dads-framework/testing": ">=0.6.9 <1.0.0" },
  });

  const subjects = releaseSubjects(repoRoot, tarDir, "framework");
  assert.equal(subjects.length, 18);
  const toolbox = subjects.find(({ name }) => name === "@dads-framework/toolbox");
  // Testing packages are already on npm, so only in-scope packages order the waves.
  assert.deepEqual(toolbox.dependencies, ["@dads-framework/access"]);
  assert.equal(toolbox.wave, 2);

  rmSync(join(tarDir, `dads-framework-core-${version}.tgz`));
  pack("@dads-framework/testing", { version: testingReleaseVersion(repoRoot) });
  assert.throws(() => releaseSubjects(repoRoot, tarDir, "framework"), /Unexpected package manifest/);
});

test("pack-preflight argument parser supports --scope testing and rejects invalid combinations", () => {
  assert.deepEqual(parsePackPreflightArgs([]), {
    packageName: undefined,
    outputDirectory: undefined,
    scope: "all",
  });
  assert.deepEqual(parsePackPreflightArgs(["--scope", "testing"]), {
    packageName: undefined,
    outputDirectory: undefined,
    scope: "testing",
  });
  const withOutput = parsePackPreflightArgs(["--scope", "testing", "--output", "tmp/out"]);
  assert.equal(withOutput.scope, "testing");
  assert.equal(withOutput.packageName, undefined);
  assert.ok(withOutput.outputDirectory?.endsWith("tmp/out"));

  assert.throws(() => parsePackPreflightArgs(["--scope", "invalid"]), /Unsupported release scope/);
  assert.throws(() => parsePackPreflightArgs(["@dads-framework/testing", "--output", "tmp/out"]), /Cannot combine/);
});

test("releaseSubjects supports testing scope with 13 packages and 3 dependency waves", (context) => {
  const tarDir = mkdtempSync(join(tmpdir(), "dads-release-subjects-"));
  context.after(() => rmSync(tarDir, { recursive: true, force: true }));

  const testingVersion = testingReleaseVersion(repoRoot);
  const repository = `git+https://github.com/${repositorySlug(repoRoot)}.git`;
  const facade = JSON.parse(readFileSync(join(repoRoot, "packages/testing/core/package.json"), "utf8"));
  const nativeNames = Object.keys(facade.optionalDependencies ?? {});
  assert.equal(nativeNames.length, 7);

  for (const name of nativeNames) {
    const suffix = name.replace("@dads-framework/", "");
    createFakeTarball(tarDir, `dads-framework-${suffix}-${testingVersion}.tgz`, {
      name,
      version: testingVersion,
      repository: { type: "git", url: repository },
    });
  }
  const standaloneCompanions = TESTING_COMPANION_PACKAGES.filter((name) => name !== "@dads-framework/testing-nx");
  for (const name of standaloneCompanions) {
    createFakeTarball(tarDir, `dads-framework-${name.replace("@dads-framework/", "")}-${testingVersion}.tgz`, {
      name,
      version: testingVersion,
      repository: { type: "git", url: repository },
    });
  }
  createFakeTarball(tarDir, `dads-framework-testing-${testingVersion}.tgz`, {
    name: "@dads-framework/testing",
    version: testingVersion,
    dependencies: { "@dads-framework/path-aliases": testingVersion },
    optionalDependencies: Object.fromEntries(nativeNames.map((name) => [name, testingVersion])),
    repository: { type: "git", url: repository },
  });
  createFakeTarball(tarDir, `dads-framework-testing-nx-${testingVersion}.tgz`, {
    name: "@dads-framework/testing-nx",
    version: testingVersion,
    dependencies: { "@dads-framework/testing": testingVersion },
    repository: { type: "git", url: repository },
  });

  const subjects = releaseSubjects(repoRoot, tarDir, "testing");
  assert.equal(subjects.length, 13);
  const wave1 = subjects.filter((entry) => entry.wave === 1);
  const wave2 = subjects.filter((entry) => entry.wave === 2);
  const wave3 = subjects.filter((entry) => entry.wave === 3);
  assert.deepEqual(wave1.map((entry) => entry.name).sort(), [...nativeNames, ...standaloneCompanions].sort());
  assert.equal(wave2.length, 1);
  assert.equal(wave2[0].name, "@dads-framework/testing");
  assert.equal(wave2[0].version, testingVersion);
  assert.deepEqual(wave2[0].dependencies, [...nativeNames, "@dads-framework/path-aliases"].sort());
  assert.equal(wave3.length, 1);
  assert.equal(wave3[0].name, "@dads-framework/testing-nx");
  assert.deepEqual(wave3[0].dependencies, ["@dads-framework/testing"]);

  // Full scope rejects a testing-only tarball directory.
  assert.throws(() => releaseSubjects(repoRoot, tarDir, "all"), /Expected exactly 31 release tarballs/);
});

test("testingSourceSteps covers all required testing-scope release proofs", () => {
  const steps = testingSourceSteps(repoRoot, { VITEST_MAX_WORKERS: "2" });
  const byId = new Map(steps.map((step) => [step.id, step]));
  for (const required of [
    "sync-licenses",
    "build",
    "format",
    "vitest-testing",
    "test-types",
    "eslint-testing",
    "docs",
    "invariants",
    "dependency-boundaries",
    "private-references",
    "api-report",
    "markdown-links",
    "script-tests",
  ]) {
    assert.ok(byId.has(required), `missing testing-source step ${required}`);
  }
  assert.ok(byId.get("vitest-testing").args.includes("--maxWorkers=2"));
  assert.ok(byId.get("vitest-testing").args.includes("packages/testing/core/"));
  const scriptTestArgs = byId.get("script-tests").args;
  assert.ok(scriptTestArgs.includes("scripts/release/release-scope.test.mjs"));
  assert.ok(scriptTestArgs.includes("scripts/testing/verify-testing-release.test.mjs"));
});

test("release workflows split facade build and pin gitleaks SHA-256 without weakening scope=all", () => {
  const nativeWorkflow = readFileSync(join(repoRoot, ".github/workflows/testing-native-release.yml"), "utf8");
  assert.match(nativeWorkflow, /^ {2}facade:/m);
  assert.match(nativeWorkflow, /^ {4}needs: facade$/m);
  assert.match(nativeWorkflow, /dads-testing-facade-\$\{\{ github\.run_attempt \}\}/);
  // Only the single ubuntu facade job runs npm ci; the 5 OS native runners do not.
  assert.equal([...nativeWorkflow.matchAll(/npm ci --ignore-scripts/g)].length, 1);

  const releaseWorkflow = readFileSync(join(repoRoot, ".github/workflows/release-artifacts.yml"), "utf8");
  assert.match(releaseWorkflow, /node scripts\/release\/verify-testing-source\.mjs/);
  assert.match(releaseWorkflow, /npm run verify -- --no-cache --require-receipt/);
  assert.match(releaseWorkflow, /9991e0b2903da4c8f6122b5c3186448b927a5da4deef1fe45271c3793f4ee29c/);
  assert.doesNotMatch(releaseWorkflow, /actions\/setup-go/);
});

test("npm publishing is opt-in, main-only, bound to the release environment, and carries no npm token", () => {
  const workflow = readFileSync(join(repoRoot, RELEASE_WORKFLOW), "utf8");
  const input = workflow.slice(workflow.indexOf("      publish:\n"), workflow.indexOf("\npermissions:"));
  assert.match(input, /default: false/);
  assert.match(input, /type: boolean/);

  const beforePublish = workflow.slice(0, workflow.indexOf("\n  publish:\n"));
  const job = workflow.slice(workflow.indexOf("\n  publish:\n"));
  assert.match(job, /needs: \[sign\]/);
  assert.match(job, /needs\.sign\.result == 'success' && inputs\.publish == true/);
  assert.match(job, /github\.ref == 'refs\/heads\/main' && github\.event\.repository\.private == false/);
  assert.match(job, /^ {4}environment: release$/m);
  assert.match(job, /permissions:\n {6}contents: read\n {6}id-token: write\n/);
  assert.match(job, /name: \$\{\{ needs\.sign\.outputs\.artifact \}\}/);
  assert.match(job, /node scripts\/release\/publish-oidc\.mjs/);
  // Artifact-only jobs stay outside the environment so dry runs do not wait for review.
  assert.doesNotMatch(beforePublish, /^ +environment:/m);
  assert.doesNotMatch(workflow, /^ +registry-url:|secrets\.|^ +NODE_AUTH_TOKEN:/m);
});
