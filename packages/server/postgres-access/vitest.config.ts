import { configDefaults, defineConfig } from "vitest/config";

const tier = process.env["VITEST_TIER"];
const suites = {
  integration: ["src/**/*.integration.test.ts"],
  benchmark: ["src/**/*.benchmark.test.ts"],
};

export default defineConfig({
  test: {
    root: import.meta.dirname,
    include: tier === "integration" || tier === "benchmark" ? suites[tier] : ["src/**/*.test.ts"],
    exclude:
      tier === "integration" || tier === "benchmark"
        ? [...configDefaults.exclude, "**/dist/**"]
        : [...configDefaults.exclude, "**/dist/**", ...suites.integration, ...suites.benchmark],
    // The container tier shares one Postgres (a private database per file)
    // and one SpiceDB (a private datastore per caller) for the whole run, so
    // container start-up never competes with the queries under test.
    ...(tier === "integration"
      ? {
          globalSetup: [
            "../postgres/src/testing/global-setup/index.ts",
            "../spicedb-access/src/testing/shared-spice-db-global-setup.ts",
          ],
        }
      : {}),
  },
});
