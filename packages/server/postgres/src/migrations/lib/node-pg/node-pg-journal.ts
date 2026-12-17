import type { PostgresQueryResult as QueryResult, PostgresQueryResultRow as QueryResultRow } from "../../../index.js";

/**
 * The runner's journal tables, and the read-only view of them. Kept apart
 * from the runner so a reader (the API's status page) can see what a
 * database ran without bundling node-pg-migrate.
 */
export const NODE_PG_JOURNAL_SCHEMA = "dads_migration";
export const NODE_PG_APPLIED_TABLE = "dads_node_pg_migrations";
export const NODE_PG_CHECKSUM_TABLE = "dads_node_pg_checksums";
export const NODE_PG_CHECKSUM_STAGING_TABLE = "dads_node_pg_checksum_staging";
/** An older runner sees this unknown applied identity and refuses before SQL. */
export const NODE_PG_GRAPH_PROTOCOL = "__dads_dependency_migration_graph_v1__";

/**
 * Caller-configurable journal identifiers. Every field is optional and defaults
 * to the standard `dads_*` names so existing databases work unchanged while
 * applications with an existing journal (for example `command_migration.*`) can
 * target their own schema, tables, trigger, and protocol fence.
 */
export type NodePgJournalConfig = {
  readonly journalSchema?: string;
  readonly appliedTable?: string;
  readonly checksumTable?: string;
  readonly stagingTable?: string;
  readonly protocolMarker?: string;
  /** Trigger name on `appliedTable`; defaults to `${checksumTable}_on_apply`. */
  readonly checksumTriggerName?: string;
};

/** Fully resolved and validated journal identifiers ready for SQL queries. */
export type ResolvedNodePgJournalConfig = {
  readonly journalSchema: string;
  readonly appliedTable: string;
  readonly checksumTable: string;
  readonly stagingTable: string;
  readonly protocolMarker: string;
  readonly checksumTriggerName: string;
};

export const DEFAULT_NODE_PG_JOURNAL_CONFIG: ResolvedNodePgJournalConfig = {
  journalSchema: NODE_PG_JOURNAL_SCHEMA,
  appliedTable: NODE_PG_APPLIED_TABLE,
  checksumTable: NODE_PG_CHECKSUM_TABLE,
  stagingTable: NODE_PG_CHECKSUM_STAGING_TABLE,
  protocolMarker: NODE_PG_GRAPH_PROTOCOL,
  checksumTriggerName: `${NODE_PG_CHECKSUM_TABLE}_on_apply`,
};

const PG_IDENTIFIER_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_$]{0,62}$/;

function validatePgIdentifier(value: string, fieldName: string): string {
  if (!PG_IDENTIFIER_PATTERN.test(value)) {
    throw new Error(
      `Invalid PostgreSQL identifier for ${fieldName}: "${value}". Expected 1-63 ASCII identifier characters matching ${PG_IDENTIFIER_PATTERN.source}.`,
    );
  }
  return value;
}

function validateProtocolMarker(value: string): string {
  if (value.length === 0 || value.length > 255 || value.includes("\0")) {
    throw new Error("Invalid protocolMarker: expected a non-empty string up to 255 characters without NUL bytes.");
  }
  return value;
}

function assertDistinctJournalTables(appliedTable: string, checksumTable: string, stagingTable: string): void {
  if (new Set([appliedTable, checksumTable, stagingTable]).size !== 3) {
    throw new Error("Journal table names (appliedTable, checksumTable, stagingTable) must all be distinct.");
  }
}

/** Resolves optional journal overrides against the `dads_*` defaults and validates every identifier. */
export function resolveNodePgJournalConfig(config?: NodePgJournalConfig): ResolvedNodePgJournalConfig {
  if (config === undefined) {
    return DEFAULT_NODE_PG_JOURNAL_CONFIG;
  }
  const journalSchema = validatePgIdentifier(config.journalSchema ?? NODE_PG_JOURNAL_SCHEMA, "journalSchema");
  const appliedTable = validatePgIdentifier(config.appliedTable ?? NODE_PG_APPLIED_TABLE, "appliedTable");
  const checksumTable = validatePgIdentifier(config.checksumTable ?? NODE_PG_CHECKSUM_TABLE, "checksumTable");
  const stagingTable = validatePgIdentifier(config.stagingTable ?? NODE_PG_CHECKSUM_STAGING_TABLE, "stagingTable");
  const protocolMarker = validateProtocolMarker(config.protocolMarker ?? NODE_PG_GRAPH_PROTOCOL);
  const checksumTriggerName = validatePgIdentifier(
    config.checksumTriggerName ?? `${checksumTable}_on_apply`,
    "checksumTriggerName",
  );
  assertDistinctJournalTables(appliedTable, checksumTable, stagingTable);
  return {
    journalSchema,
    appliedTable,
    checksumTable,
    stagingTable,
    protocolMarker,
    checksumTriggerName,
  };
}

/** What reading the journal needs: a `pg` Client or Pool both fit. */
export type NodePgJournalQueryClient = {
  query<Row extends QueryResultRow>(text: string, values?: unknown[]): Promise<QueryResult<Row>>;
};

/** One applied-journal row joined with its checksum row, if it has one. */
export type AppliedNodePgMigration = {
  /** The journal name: the file name without `.ts`. */
  journalName: string;
  ranAt: Date;
  /** Null when the checksum journal has no row for it (or does not exist). */
  sha256: string | null;
};

/**
 * Reads what this database recorded as applied, in the order it ran — read
 * only, for reporting. A database the runner never touched has no journal
 * tables, which reads as nothing applied rather than an error.
 *
 * `run_on` is a `timestamp` without zone that node-pg-migrate fills with
 * NOW() in the writing session's zone; it is read back in this session's zone
 * (the same server default) so the Date is the instant it ran, not a
 * wall-clock reading reinterpreted in the API process's zone.
 */
export async function readAppliedNodePgJournal(
  client: NodePgJournalQueryClient,
  journal?: NodePgJournalConfig,
): Promise<AppliedNodePgMigration[]> {
  const resolved = resolveNodePgJournalConfig(journal);
  if (!(await relationExists(client, resolved.journalSchema, resolved.appliedTable))) {
    return [];
  }
  const hasChecksums = await relationExists(client, resolved.journalSchema, resolved.checksumTable);
  const result = await client.query<{
    name: string;
    ran_at: Date;
    sha256: string | null;
  }>(
    hasChecksums
      ? `SELECT applied.name,
                applied.run_on AT TIME ZONE current_setting('TimeZone') AS ran_at,
                checksum.sha256
         FROM "${resolved.journalSchema}"."${resolved.appliedTable}" applied
         LEFT JOIN "${resolved.journalSchema}"."${resolved.checksumTable}" checksum
           ON checksum.name = applied.name
         WHERE applied.name <> $1
         ORDER BY applied.run_on, applied.id`
      : `SELECT name,
                run_on AT TIME ZONE current_setting('TimeZone') AS ran_at,
                NULL::varchar AS sha256
         FROM "${resolved.journalSchema}"."${resolved.appliedTable}"
         WHERE name <> $1
         ORDER BY run_on, id`,
    [resolved.protocolMarker],
  );
  return result.rows.map((row) => ({
    journalName: row.name,
    ranAt: row.ran_at,
    sha256: row.sha256,
  }));
}

/** True when `schema.table` exists as an ordinary table. */
export async function relationExists(
  client: NodePgJournalQueryClient,
  schemaName: string,
  tableName: string,
): Promise<boolean> {
  const result = await client.query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind = 'r'
     ) AS exists`,
    [schemaName, tableName],
  );
  return result.rows[0]?.exists === true;
}
