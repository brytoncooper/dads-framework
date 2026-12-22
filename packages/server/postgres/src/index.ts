export {
  createAttributedPool,
  stampClientWithActor,
  type ActorStampableClient,
  type AuditActorSource,
} from "./lib/attributed-pool.js";
export { DEFAULT_AUDIT_ACTOR_SETTING_NAME } from "./lib/audit-actor-setting-name.js";
export { bytea } from "./lib/bytea-column.js";
export { compileColumnClause, escapeLikePattern } from "./lib/compile-column-clause.js";
export {
  compileFilters,
  type FilterColumnMap,
  type FilterColumnResolver,
  type FilterColumnTarget,
} from "./lib/compile-filters.js";
export {
  connectPostgresClient,
  type PostgresClient,
  type PostgresQueryConfig,
  type PostgresQueryResult,
  type PostgresQueryResultRow,
} from "./lib/connect-postgres-client.js";
export { inet } from "./lib/inet-column.js";
export {
  createPostgresConnection,
  type CreatePostgresConnectionOptions,
  type PostgresConnection,
} from "./lib/create-postgres-connection.js";
export {
  createPostgresLockPool,
  LOCK_POOL_BRAND,
  type CreatePostgresLockPoolOptions,
  type LockPool,
  type LockPoolBrand,
  type PostgresLockPool,
} from "./lib/lock-pool.js";
export { NestedQueryPoolCheckoutError } from "./lib/nested-checkout-guard.js";
export type { PostgresPoolErrorLog } from "./lib/pool-lifecycle.js";
export {
  databaseService,
  postgresPoolService,
  providePostgresDatabase,
  type PgPool,
  type ProvidePostgresDatabaseOptions,
} from "./lib/database-service.js";
export type { DrizzleHandle } from "./drizzle.js";
export { eventActorColumns, type EventActorColumns, type PersistedEventActor } from "./lib/event-actor-columns.js";
export { loadPageAndTotal, sqlOffsetForPage } from "./lib/load-page-and-total.js";
export { isUniqueViolation } from "./lib/unique-violation.js";
export {
  applySyncedRows,
  excluded,
  excludedAll,
  newerOrDifferent,
  sqlStateOf,
  SYNCED_ROW_IMMUTABLE_DIFFERS,
  SYNCED_VALUE_UNKNOWN,
  type SyncedRowChange,
  type SyncedRowOutcome,
  type SyncedRowTransaction,
  type SyncedRowWriter,
} from "./lib/synced-rows.js";
export { xid8 } from "./lib/xid8-column.js";
export { updateAtRowVersion } from "./lib/update-at-row-version.js";
