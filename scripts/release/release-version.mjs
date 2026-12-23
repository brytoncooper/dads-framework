import { readFileSync } from "node:fs";
import { join } from "node:path";

const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/;
const RELEASE_SCOPES = new Set(["all", "framework", "testing"]);
export const TESTING_FACADE_PACKAGE = "@dads-framework/testing";
const TESTING_NATIVE_PREFIX = "@dads-framework/testing-native-";
/** JavaScript packages released with the testing facade and versioned from packages/testing/core. */
export const TESTING_COMPANION_PACKAGES = Object.freeze([
  "@dads-framework/path-aliases",
  "@dads-framework/testing-dst",
  "@dads-framework/testing-esbuild",
  "@dads-framework/testing-eslint",
  "@dads-framework/testing-nx",
]);

function readSemverVersion(filePath, label) {
  const { version } = JSON.parse(readFileSync(filePath, "utf8"));
  if (typeof version !== "string" || !SEMVER_PATTERN.test(version)) {
    throw new Error(`Expected a release version in ${label}.`);
  }
  return version;
}

export function releaseVersion(root) {
  return readSemverVersion(join(root, "package.json"), "the root package.json");
}

export function testingReleaseVersion(root) {
  return readSemverVersion(
    join(root, "packages", "testing", "core", "package.json"),
    "packages/testing/core/package.json",
  );
}

export function isTestingReleasePackage(name) {
  return (
    name === TESTING_FACADE_PACKAGE ||
    TESTING_COMPANION_PACKAGES.includes(name) ||
    name.startsWith(TESTING_NATIVE_PREFIX)
  );
}

export function expectedPackageVersion(root, name) {
  return isTestingReleasePackage(name) ? testingReleaseVersion(root) : releaseVersion(root);
}

/** The testing packages version separately, so "framework" is exactly everything else. */
export function isInReleaseScope(name, scope) {
  return scope === "all" || isTestingReleasePackage(name) === (scope === "testing");
}

export function normalizeReleaseScope(scope = "all") {
  if (!RELEASE_SCOPES.has(scope)) {
    throw new Error(`Unsupported release scope "${String(scope)}". Expected "all", "framework", or "testing".`);
  }
  return scope;
}
