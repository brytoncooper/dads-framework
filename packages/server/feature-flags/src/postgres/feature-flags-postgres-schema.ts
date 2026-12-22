import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { definePlugin } from "@dads-framework/core/plugin";

function migrationDirectory(): string {
  const base =
    typeof import.meta.url === "string" && import.meta.url.length > 0
      ? import.meta.url
      : pathToFileURL(resolve("index.js")).href;
  return fileURLToPath(new URL("../../src/postgres/migrations/", base));
}

/** Install this schema only when the application uses the Postgres flag store. */
export const featureFlagsPostgresSchema = definePlugin({
  name: "feature-flags-postgres",
  contributes: {
    migrations: [
      {
        directory: migrationDirectory(),
      },
    ],
  },
});
