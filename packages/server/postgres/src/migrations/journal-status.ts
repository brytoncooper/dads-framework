/**
 * Read-only view of what a build ships and what a database ran, for
 * reporting (`@dads-framework/postgres/migrations/journal-status`). A separate
 * entry so a reader such as the API never bundles the runner: nothing behind
 * it imports node-pg-migrate or the migration module loader.
 */
export type { ShippedDatabaseMigrationFile } from "./lib/node-pg/domain-migration.js";
export {
  DEFAULT_NODE_PG_JOURNAL_CONFIG,
  NODE_PG_APPLIED_TABLE,
  NODE_PG_CHECKSUM_STAGING_TABLE,
  NODE_PG_CHECKSUM_TABLE,
  NODE_PG_GRAPH_PROTOCOL,
  NODE_PG_JOURNAL_SCHEMA,
  type AppliedNodePgMigration,
  type NodePgJournalConfig,
  type NodePgJournalQueryClient,
  type ResolvedNodePgJournalConfig,
  readAppliedNodePgJournal,
  resolveNodePgJournalConfig,
} from "./lib/node-pg/node-pg-journal.js";
export { listShippedDatabaseMigrations } from "./lib/node-pg/shipped-migration-files.js";
export { defaultMigrationWorkspace, type MigrationWorkspace } from "./lib/node-pg/migration-workspace.js";
