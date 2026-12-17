import type { MigrationWorkspace } from "./migration-workspace.js";
import { PG_MIGRATE_LOCK_ID, runner } from "node-pg-migrate";
import { connectPostgresClient, stampClientWithActor, type PostgresClient as Client } from "../../../index.js";

import { systemActor } from "@dads-framework/core/audit-actor";

import { applyGraphMigrations } from "./apply-graph-migrations.js";
import { discoverDomainMigrations } from "./discover-domain-migrations.js";
import type { DiscoveredDomainMigration } from "./domain-migration.js";
import { fileSha256 } from "./migration-checksum.js";
import { NodePgMigrationJournalError } from "./migration-journal-error.js";
import {
  relationExists,
  resolveNodePgJournalConfig,
  type NodePgJournalConfig,
  type ResolvedNodePgJournalConfig,
} from "./node-pg-journal.js";
import { legacyFingerprint, readValidatedMigrationPlan } from "./read-validated-migration-plan.js";

export {
  DEFAULT_NODE_PG_JOURNAL_CONFIG,
  NODE_PG_APPLIED_TABLE,
  NODE_PG_CHECKSUM_STAGING_TABLE,
  NODE_PG_CHECKSUM_TABLE,
  NODE_PG_GRAPH_PROTOCOL,
  NODE_PG_JOURNAL_SCHEMA,
  resolveNodePgJournalConfig,
  type NodePgJournalConfig,
  type ResolvedNodePgJournalConfig,
} from "./node-pg-journal.js";

export type NodePgMigrationRunnerInput = {
  databaseUrl: string;
  workspace: MigrationWorkspace;
  /** Optional custom journal schema, tables, trigger, and protocol marker (defaults to `dads_*`). */
  journal?: NodePgJournalConfig;
};

export { NodePgMigrationJournalError } from "./migration-journal-error.js";

export async function stampNodePgJournalAsApplied(input: NodePgMigrationRunnerInput): Promise<void> {
  const journal = resolveNodePgJournalConfig(input.journal);
  const discovered = await discoverDomainMigrations({
    workspace: input.workspace,
  });
  if (discovered.some((migration) => migration.dependsOn !== undefined)) {
    throw new NodePgMigrationJournalError(
      "NODE_PG_MIGRATION_GRAPH_ADOPTION_REFUSED",
      "",
      "schema equality cannot prove dependency migration data changes; migrate from a recorded journal",
    );
  }
  const client = await connectPostgresClient(input.databaseUrl);
  try {
    await lockMigrations(client);
    await stampMigrationActor(client);
    await ensureChecksumJournal(client, journal);
    await ensureAppliedJournal(client, journal);
    await client.query("BEGIN");
    for (const migration of discovered) {
      await client.query(
        `INSERT INTO "${journal.journalSchema}"."${journal.checksumTable}" (name, sha256, applied_at)
         VALUES ($1, $2, NOW())
         ON CONFLICT (name) DO NOTHING`,
        [migration.journalName, await fileSha256(migration.filePath)],
      );
      await client.query(
        `INSERT INTO "${journal.journalSchema}"."${journal.appliedTable}" (name, run_on)
         SELECT $1::varchar, NOW()
         WHERE NOT EXISTS (
           SELECT 1
           FROM "${journal.journalSchema}"."${journal.appliedTable}"
           WHERE name = $1::varchar
         )`,
        [migration.journalName],
      );
    }
    await client.query("COMMIT");
    await installChecksumTrigger(client, journal);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    await client.end();
  }
}

export async function runNodePgMigrations(input: NodePgMigrationRunnerInput): Promise<void> {
  const journal = resolveNodePgJournalConfig(input.journal);
  const discovered = await discoverDomainMigrations({
    workspace: input.workspace,
  });
  const client = await connectPostgresClient(input.databaseUrl);
  try {
    await lockMigrations(client);
    await stampMigrationActor(client);
    const { pending, protocolApplied } = await readValidatedMigrationPlan(client, discovered, journal);
    if (pending.length === 0) {
      return;
    }

    await ensureChecksumJournal(client, journal);
    await stagePendingChecksums(client, pending, journal);
    const legacy = discovered.filter((migration) => migration.dependsOn === undefined);
    if (pending.some((migration) => migration.dependsOn === undefined))
      await runner({
        dbClient: client,
        dir: legacy.map((migration) => migration.filePath),
        useGlob: true,
        direction: "up",
        migrationsTable: journal.appliedTable,
        migrationsSchema: journal.journalSchema,
        createMigrationsSchema: true,
        checkOrder: true,
        singleTransaction: true,
        noLock: true,
        logger: silentLogger,
      });
    const graph = pending.filter((migration) => migration.dependsOn !== undefined);
    if (graph.length > 0) {
      await client.query(
        `INSERT INTO "${journal.journalSchema}"."${journal.stagingTable}" (name, sha256) VALUES ($1, $2)`,
        [journal.protocolMarker, await legacyFingerprint(discovered)],
      );
      await applyGraphMigrations(client, graph, protocolApplied, journal);
    }
  } finally {
    await client.end();
  }
}

/**
 * Attributes everything this connection does to `system:migration`.
 * The runner holds one raw client for the whole run rather than a
 * pool, so the stamp goes on once, right after connecting, and the session
 * keeps it — which matters for the migrations that backfill data rather than
 * only change shape.
 */
/** Every row a migration writes is audited as the system's migration actor. */
async function stampMigrationActor(client: Client): Promise<void> {
  await stampClientWithActor(client, systemActor("migration"));
}

async function lockMigrations(client: Client): Promise<void> {
  const result = await client.query<{ locked: boolean }>("SELECT pg_try_advisory_lock($1) AS locked", [
    PG_MIGRATE_LOCK_ID,
  ]);
  if (result.rows[0]?.locked !== true) {
    throw new NodePgMigrationJournalError(
      "NODE_PG_MIGRATION_LOCKED",
      "",
      "another migration connection holds the migration advisory lock",
    );
  }
}

async function ensureChecksumJournal(client: Client, journal: ResolvedNodePgJournalConfig): Promise<void> {
  await client.query(`CREATE SCHEMA IF NOT EXISTS "${journal.journalSchema}"`);
  await client.query(
    `CREATE TABLE IF NOT EXISTS "${journal.journalSchema}"."${journal.checksumTable}" (
      name varchar(255) PRIMARY KEY,
      sha256 varchar(64) NOT NULL,
      applied_at timestamptz NOT NULL
    )`,
  );
  await client.query(
    `CREATE TABLE IF NOT EXISTS "${journal.journalSchema}"."${journal.stagingTable}" (
      name varchar(255) PRIMARY KEY,
      sha256 varchar(64) NOT NULL
    )`,
  );
  await client.query(
    `CREATE OR REPLACE FUNCTION "${journal.journalSchema}".write_node_pg_checksum()
     RETURNS trigger
     LANGUAGE plpgsql
     AS $$
     BEGIN
       INSERT INTO "${journal.journalSchema}"."${journal.checksumTable}" (name, sha256, applied_at)
       SELECT name, sha256, NOW()
       FROM "${journal.journalSchema}"."${journal.stagingTable}"
       WHERE name = NEW.name;
       IF NOT FOUND THEN
         RAISE EXCEPTION 'missing checksum staging for %', NEW.name;
       END IF;
       RETURN NEW;
     END;
     $$`,
  );
}

async function stagePendingChecksums(
  client: Client,
  pending: readonly DiscoveredDomainMigration[],
  journal: ResolvedNodePgJournalConfig,
): Promise<void> {
  await client.query(`TRUNCATE "${journal.journalSchema}"."${journal.stagingTable}"`);
  for (const migration of pending) {
    await client.query(
      `INSERT INTO "${journal.journalSchema}"."${journal.stagingTable}" (name, sha256)
       VALUES ($1, $2)`,
      [migration.journalName, await fileSha256(migration.filePath)],
    );
  }

  await ensureAppliedJournal(client, journal);
  await installChecksumTrigger(client, journal);
}

async function ensureAppliedJournal(client: Client, journal: ResolvedNodePgJournalConfig): Promise<void> {
  if (!(await relationExists(client, journal.journalSchema, journal.appliedTable))) {
    await client.query(
      `CREATE TABLE "${journal.journalSchema}"."${journal.appliedTable}" (
        id SERIAL PRIMARY KEY,
        name varchar(255) NOT NULL,
        run_on timestamp NOT NULL
      )`,
    );
  }
}

async function installChecksumTrigger(client: Client, journal: ResolvedNodePgJournalConfig): Promise<void> {
  await client.query(
    `DROP TRIGGER IF EXISTS "${journal.checksumTriggerName}"
     ON "${journal.journalSchema}"."${journal.appliedTable}"`,
  );
  await client.query(
    `CREATE TRIGGER "${journal.checksumTriggerName}"
     AFTER INSERT ON "${journal.journalSchema}"."${journal.appliedTable}"
     FOR EACH ROW
     EXECUTE FUNCTION "${journal.journalSchema}".write_node_pg_checksum()`,
  );
}

const silentLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};
