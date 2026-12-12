import { SHARED_TEST_SPICE_DB_ENDPOINT, startSharedTestSpiceDb } from "./start-test-spice-db.js";

/**
 * Whether a vitest run should start the one `serve-testing` SpiceDB its
 * integration workers share. Only the container tier needs one; the nightly
 * `CONTAINER_PER_FILE=1` job keeps a container per file, and an endpoint an
 * outer process already published is reused as-is.
 */
export function shouldStartSharedTestSpiceDb(env: Readonly<Record<string, string | undefined>>): boolean {
  if (env["VITEST_TIER"] !== "integration") return false;
  if (env["CONTAINER_PER_FILE"] === "1") return false;
  const inherited = env[SHARED_TEST_SPICE_DB_ENDPOINT];
  return inherited === undefined || inherited === "";
}

/**
 * Vitest `globalSetup` for projects whose integration suites call
 * `startTestSpiceDb()`: one SpiceDB process per run, one isolated datastore
 * per caller (each caller gets its own preshared key). Workers inherit the
 * endpoint through the environment, as they inherit the shared Postgres URL.
 */
export default async function setup(): Promise<() => Promise<void>> {
  if (!shouldStartSharedTestSpiceDb(process.env)) return () => Promise.resolve();
  const shared = await startSharedTestSpiceDb();
  process.env[SHARED_TEST_SPICE_DB_ENDPOINT] = shared.endpoint;
  return async () => {
    Reflect.deleteProperty(process.env, SHARED_TEST_SPICE_DB_ENDPOINT);
    await shared.stop();
  };
}
