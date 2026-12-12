import { expect, it } from "vitest";
import { shouldStartSharedTestSpiceDb } from "./shared-spice-db-global-setup.js";

it("starts one shared SpiceDB only for a container-tier run without an inherited endpoint", () => {
  expect(shouldStartSharedTestSpiceDb({ VITEST_TIER: "integration" })).toBe(true);
  expect(shouldStartSharedTestSpiceDb({ VITEST_TIER: "integration", SHARED_TEST_SPICE_DB_ENDPOINT: "" })).toBe(true);
  expect(shouldStartSharedTestSpiceDb({})).toBe(false);
  expect(shouldStartSharedTestSpiceDb({ VITEST_TIER: "benchmark" })).toBe(false);
  expect(shouldStartSharedTestSpiceDb({ VITEST_TIER: "integration", CONTAINER_PER_FILE: "1" })).toBe(false);
  expect(
    shouldStartSharedTestSpiceDb({ VITEST_TIER: "integration", SHARED_TEST_SPICE_DB_ENDPOINT: "localhost:1" }),
  ).toBe(false);
});
