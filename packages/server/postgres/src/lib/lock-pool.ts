import { Pool } from "pg";

import { closeOnce, logPoolErrors, type PostgresPoolErrorLog } from "./pool-lifecycle.js";
import { checkedTimeoutMs } from "./query-pool-config.js";

const DEFAULT_LOCK_CONNECTIONS = 10;
const DEFAULT_LOCK_CONNECTION_TIMEOUT_MS = 5_000;

export const LOCK_POOL_BRAND: unique symbol = Symbol("LockPool");

/** Marks a pool as dedicated to session advisory locks. A test fake declares it itself. */
export type LockPoolBrand = { readonly [LOCK_POOL_BRAND]: true };

export type CreatePostgresLockPoolOptions = {
  /** Postgres connection string from the validated environment. */
  readonly connectionString: string;
  /** The most locks this pool holds at once, one connection each. Defaults to 10. */
  readonly maxConnections?: number;
  /**
   * How long a caller waits for a lock connection before failing. Defaults to
   * 5 000 ms; `0` waits forever.
   */
  readonly connectionTimeoutMillis?: number;
};

export type PostgresLockPool = {
  readonly pool: Pool & LockPoolBrand;
  /** Ends the pool. Safe to call twice. */
  readonly close: () => Promise<void>;
};

/**
 * A pool that only holds session advisory locks. Code that takes one accepts
 * no ordinary pool, so a lock cannot be taken on the pool its work queries.
 */
export type LockPool = PostgresLockPool["pool"];

/**
 * Opens a pool for session advisory locks, separate from the query pool. A
 * lock holder keeps its connection while its work queries elsewhere; on one
 * shared pool, enough holders leave no connection for that work and all wait
 * on each other.
 *
 * It sends no `statement_timeout` or `idle_in_transaction_session_timeout`:
 * waiting for a lock and holding one idle are what these sessions do.
 */
export function createPostgresLockPool(
  options: CreatePostgresLockPoolOptions,
  log: PostgresPoolErrorLog,
): PostgresLockPool {
  const unbranded = new Pool({
    connectionString: options.connectionString,
    max: options.maxConnections ?? DEFAULT_LOCK_CONNECTIONS,
    connectionTimeoutMillis: checkedTimeoutMs(
      "connectionTimeoutMillis",
      options.connectionTimeoutMillis ?? DEFAULT_LOCK_CONNECTION_TIMEOUT_MS,
    ),
  });
  logPoolErrors(unbranded, log);
  const brand: LockPoolBrand = { [LOCK_POOL_BRAND]: true };
  const pool = Object.assign(unbranded, brand);
  return { pool, close: closeOnce(pool) };
}
