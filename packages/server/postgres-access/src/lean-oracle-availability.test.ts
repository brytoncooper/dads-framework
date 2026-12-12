import { expect, it } from "vitest";
import { leanOracleAvailable } from "../test-support/lean-oracle-availability.js";

it("skips without the oracle locally and fails the run when the gate requires it", () => {
  const missing = "/nonexistent/dads-access-oracle";
  expect(leanOracleAvailable(missing, {})).toBe(false);
  expect(() => leanOracleAvailable(missing, { REQUIRE_LEAN_ORACLE: "1" })).toThrow(/Lean oracle missing/);
  expect(leanOracleAvailable(import.meta.filename, { REQUIRE_LEAN_ORACLE: "1" })).toBe(true);
});
