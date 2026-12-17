import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { introspectPostgresCatalog } from "../../../schema-generate/index.js";
import { startUnmigratedTestPostgres, type TestPostgres } from "../../../testing/index.js";
import { readMigrationCompatibilityState } from "../../compatibility/read-migration-compatibility-state.js";
import {
  NODE_PG_JOURNAL_SCHEMA,
  NodePgMigrationJournalError,
  defaultMigrationWorkspace,
  inspectNodePgMigrations,
  runDatabaseMigrations,
  runNodePgMigrations,
  stampJournalWhenSchemaMatches,
  type NodePgJournalConfig,
} from "../../index.js";
import { readAppliedNodePgJournal } from "../../journal-status.js";

const MIGRATIONS_DIR = "packages/server/organizations/src/lib/database/migrations";

const COMMAND_JOURNAL: NodePgJournalConfig = {
  journalSchema: "command_migration",
  appliedTable: "command_node_pg_migrations",
  checksumTable: "command_node_pg_checksums",
  stagingTable: "command_node_pg_checksum_staging",
  protocolMarker: "__command_dependency_migration_graph_v1__",
};

describe("configurable migration journal", () => {
  let postgres: TestPostgres;
  let workspaceRoot: string | undefined;

  beforeAll(async () => {
    postgres = await startUnmigratedTestPostgres();
  }, 120_000);

  afterEach(async () => {
    await postgres.pool.query("DROP SCHEMA IF EXISTS public CASCADE");
    await postgres.pool.query("CREATE SCHEMA public");
    await postgres.pool.query('DROP SCHEMA IF EXISTS "command_migration" CASCADE');
    await postgres.pool.query(`DROP SCHEMA IF EXISTS "${NODE_PG_JOURNAL_SCHEMA}" CASCADE`);
    if (workspaceRoot !== undefined) {
      await rm(workspaceRoot, { recursive: true, force: true });
      workspaceRoot = undefined;
    }
  });

  afterAll(async () => {
    await postgres.stop();
  });

  it("applies legacy and dependency-graph migrations into a custom journal without creating dads_migration", async () => {
    workspaceRoot = await writeWorkspace({
      "20260828120000_legacy_base.migration.ts": legacyTableMigration("legacy_items"),
      "20260829120000_graph_ext.migration.ts": graphTableMigration("graph_items", []),
    });
    const workspace = defaultMigrationWorkspace(workspaceRoot);

    await runNodePgMigrations({
      databaseUrl: postgres.connectionString,
      workspace,
      journal: COMMAND_JOURNAL,
    });

    // Default dads_migration schema must never be created.
    const dadsSchema = await postgres.pool.query<{ exists: boolean }>(
      "SELECT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = $1) AS exists",
      [NODE_PG_JOURNAL_SCHEMA],
    );
    expect(dadsSchema.rows[0]?.exists).toBe(false);

    // Custom journal holds the protocol marker, applied rows, checksums, and derived trigger.
    const appliedRaw = await postgres.pool.query<{ name: string }>(
      "SELECT name FROM command_migration.command_node_pg_migrations ORDER BY id",
    );
    expect(appliedRaw.rows.map((r) => r.name)).toEqual([
      "20260828120000_legacy_base.migration",
      "__command_dependency_migration_graph_v1__",
      "20260829120000_graph_ext.migration",
    ]);

    const triggerRow = await postgres.pool.query<{ tgname: string }>(
      `SELECT t.tgname
       FROM pg_trigger t
       JOIN pg_class c ON c.oid = t.tgrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'command_migration'
         AND c.relname = 'command_node_pg_migrations'
         AND NOT t.tgisinternal`,
    );
    expect(triggerRow.rows.map((r) => r.tgname)).toEqual(["command_node_pg_checksums_on_apply"]);

    // Status inspection and read-only journal reader honor the custom journal and hide the protocol marker.
    expect(
      await inspectNodePgMigrations({
        databaseUrl: postgres.connectionString,
        workspace,
        journal: COMMAND_JOURNAL,
      }),
    ).toBe("current");

    const journalEntries = await readAppliedNodePgJournal(postgres.pool, COMMAND_JOURNAL);
    expect(journalEntries.map((entry) => entry.journalName)).toEqual([
      "20260828120000_legacy_base.migration",
      "20260829120000_graph_ext.migration",
    ]);
    expect(journalEntries.every((entry) => entry.sha256 !== null)).toBe(true);

    // Adding 1 new migration applies only that 1 migration cleanly.
    await writeFile(
      join(workspaceRoot, MIGRATIONS_DIR, "20260830120000_graph_next.migration.ts"),
      graphTableMigration("graph_next", ["20260829120000_graph_ext.migration"]),
    );
    expect(
      await inspectNodePgMigrations({
        databaseUrl: postgres.connectionString,
        workspace,
        journal: COMMAND_JOURNAL,
      }),
    ).toBe("node-pg-pending");

    await runDatabaseMigrations(
      { databaseUrl: postgres.connectionString, workspace, journal: COMMAND_JOURNAL },
      { info: () => undefined },
    );

    expect(
      await inspectNodePgMigrations({
        databaseUrl: postgres.connectionString,
        workspace,
        journal: COMMAND_JOURNAL,
      }),
    ).toBe("current");
    const afterEntries = await readAppliedNodePgJournal(postgres.pool, COMMAND_JOURNAL);
    expect(afterEntries.map((entry) => entry.journalName)).toEqual([
      "20260828120000_legacy_base.migration",
      "20260829120000_graph_ext.migration",
      "20260830120000_graph_next.migration",
    ]);

    // Checksum tampering on an applied migration still fails closed on the custom journal.
    await writeFile(
      join(workspaceRoot, MIGRATIONS_DIR, "20260829120000_graph_ext.migration.ts"),
      graphTableMigration("graph_items_tampered", []),
    );
    await expect(
      runNodePgMigrations({
        databaseUrl: postgres.connectionString,
        workspace,
        journal: COMMAND_JOURNAL,
      }),
    ).rejects.toThrow(NodePgMigrationJournalError);
  });

  it("stamps an equivalent leftover schema into the custom journal and excludes custom journal schemas from catalog reads", async () => {
    workspaceRoot = await writeWorkspace({
      "20260828120000_legacy_base.migration.ts": legacyTableMigration("adopted_items"),
    });
    const workspace = defaultMigrationWorkspace(workspaceRoot);

    await postgres.pool.query("CREATE TABLE public.adopted_items (id integer PRIMARY KEY)");
    const outcome = await stampJournalWhenSchemaMatches(postgres.connectionString, workspace, COMMAND_JOURNAL);
    expect(outcome).toBe("stamped");

    const applied = await readAppliedNodePgJournal(postgres.pool, COMMAND_JOURNAL);
    expect(applied.map((entry) => entry.journalName)).toEqual(["20260828120000_legacy_base.migration"]);

    // Schema introspection and compatibility state both exclude the custom journal schema when asked.
    const snapshot = await introspectPostgresCatalog(postgres.pool, {
      excludeSchemas: ["command_migration"],
    });
    expect(snapshot.schemas).toEqual(["public"]);
    expect(snapshot.tables.map((t) => `${t.schema}.${t.name}`)).toEqual(["public.adopted_items"]);

    const client = await postgres.pool.connect();
    try {
      const compat = await readMigrationCompatibilityState(client, {
        excludedSchemas: ["command_migration"],
      });
      expect(Object.keys(compat.data)).toEqual(['"public"."adopted_items"']);
    } finally {
      client.release();
    }
  });
});

async function writeWorkspace(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "dads-custom-journal-"));
  const dir = join(root, MIGRATIONS_DIR);
  await mkdir(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    await writeFile(join(dir, name), content);
  }
  return root;
}

function legacyTableMigration(tableName: string): string {
  return [
    "export function up(pgm) {",
    `  pgm.sql("CREATE TABLE public.${tableName} (id integer PRIMARY KEY)");`,
    "}",
    "export function down(pgm) {",
    `  pgm.sql("DROP TABLE public.${tableName}");`,
    "}",
  ].join("\n");
}

function graphTableMigration(tableName: string, dependsOn: readonly string[]): string {
  return [
    `export const dependsOn = ${JSON.stringify(dependsOn)};`,
    "export function up(pgm) {",
    `  pgm.sql("CREATE TABLE public.${tableName} (id integer PRIMARY KEY)");`,
    "}",
    "export function down(pgm) {",
    `  pgm.sql("DROP TABLE public.${tableName}");`,
    "}",
  ].join("\n");
}
