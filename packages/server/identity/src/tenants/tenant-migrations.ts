import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

function tenantMigrationDirectory(): string {
  const base =
    typeof import.meta.url === "string" && import.meta.url.length > 0
      ? import.meta.url
      : pathToFileURL(resolve("index.js")).href;
  return fileURLToPath(new URL("../../src/tenants/migrations/", base));
}

/** A migration contribution for the tenant tables. */
export const tenantMigrations = {
  directory: tenantMigrationDirectory(),
};
