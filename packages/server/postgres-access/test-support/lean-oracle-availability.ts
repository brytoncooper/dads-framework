import { existsSync } from "node:fs";

/** Set by the Docker gate so a missing oracle fails the run instead of skipping the proof. */
export const REQUIRE_LEAN_ORACLE = "REQUIRE_LEAN_ORACLE";

/**
 * Whether the Lean differential suites can run. Locally an unbuilt oracle
 * skips them; with `REQUIRE_LEAN_ORACLE=1` it is an error.
 */
export function leanOracleAvailable(
  bin: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  if (existsSync(bin)) return true;
  if (env[REQUIRE_LEAN_ORACLE] === "1") {
    throw new Error(`Lean oracle missing at ${bin}: run \`npm run oracle:build -w @dads-framework/postgres-access\``);
  }
  return false;
}
