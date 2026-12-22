import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { createAttributedPool, type AuditActorSource } from "./attributed-pool.js";
import { installNestedCheckoutGuard } from "./nested-checkout-guard.js";
import { closeOnce, logPoolErrors, type PostgresPoolErrorLog } from "./pool-lifecycle.js";
import { queryPoolConfigOf, type QueryPoolOptions } from "./query-pool-config.js";

export type CreatePostgresConnectionOptions<TSchema extends Record<string, unknown> = Record<string, unknown>> =
  QueryPoolOptions & {
    /** Runtime Drizzle schema, assembled by the composition root from domain exports. */
    readonly schema: TSchema;
    /**
     * Where the pool reads the audit actor on every checkout. Given
     * one, the returned `pool` IS the attributed pool, so the raw-pool consumers
     * that share it — `PostgresOwnerLock`, the participant coordinator, the
     * Better Auth adapter — are attributed by construction rather than by
     * remembering to be.
     *
     * Optional because the migrator and the schema generator build connections
     * that run DDL against databases whose audit trigger does not exist yet.
     */
    readonly auditActorSource?: AuditActorSource;
    /**
     * The session setting `auditActorSource` is written to, for a database whose
     * audit trigger reads a name of its own. A lowercase two-part name such as
     * `acme.audit_actor`; any other refuses the construction. Defaults to
     * `dads.audit_actor`.
     */
    readonly auditActorSettingName?: string;
    /**
     * Whether a second checkout from this pool inside `drizzle.transaction()`
     * fails with `NestedQueryPoolCheckoutError`. Defaults to on unless
     * `NODE_ENV` is `production`.
     */
    readonly enableNestedCheckoutGuard?: boolean;
  };

export type PostgresConnection<TSchema extends Record<string, unknown> = Record<string, unknown>> = {
  readonly pool: Pool;
  readonly drizzle: NodePgDatabase<TSchema> & { $client: Pool };
  /** Ends the pool — wired into app shutdown by the composition root. */
  readonly close: () => Promise<void>;
};

/**
 * The one Drizzle/pg construction point for queries. Generic over the schema
 * so the composition root's handle keeps its table types.
 *
 * With `auditActorSource`, the pool it builds stamps the current actor onto
 * every checkout. One pool object serves Drizzle and the raw-pool
 * consumers, so attribution is a property of the connection rather than
 * something 61 writer files have to remember.
 */
export function createPostgresConnection<TSchema extends Record<string, unknown>>(
  options: CreatePostgresConnectionOptions<TSchema>,
  log: PostgresPoolErrorLog,
): PostgresConnection<TSchema> {
  const poolConfig = queryPoolConfigOf(options);
  const pool =
    options.auditActorSource === undefined
      ? new Pool(poolConfig)
      : createAttributedPool(poolConfig, options.auditActorSource, options.auditActorSettingName);
  logPoolErrors(pool, log);
  const drizzleHandle = drizzle(pool, { schema: options.schema });
  if (options.enableNestedCheckoutGuard ?? process.env["NODE_ENV"] !== "production") {
    installNestedCheckoutGuard(pool, drizzleHandle);
  }
  return { pool, drizzle: drizzleHandle, close: closeOnce(pool) };
}
