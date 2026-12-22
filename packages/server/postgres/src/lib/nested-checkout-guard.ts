import { AsyncLocalStorage } from "node:async_hooks";
import type { ExtractTablesWithRelations } from "drizzle-orm";
import type { NodePgDatabase, NodePgQueryResultHKT } from "drizzle-orm/node-postgres";
import type { PgTransaction, PgTransactionConfig } from "drizzle-orm/pg-core";
import type { Pool, PoolClient } from "pg";

type CheckoutCallback = (
  error: Error | undefined,
  client: PoolClient | undefined,
  release: (releaseError?: Error | boolean) => void,
) => void;

/**
 * A transaction holding a connection of `pool`, and the one it runs inside.
 * `open` is cleared when it ends: work it started and did not await keeps this
 * context, and may check out a connection once the transaction gave its own back.
 */
type HeldTransaction = {
  readonly pool: Pool;
  readonly outer: HeldTransaction | undefined;
  open: boolean;
};

const heldTransaction = new AsyncLocalStorage<HeldTransaction>();

/**
 * Work inside `drizzle.transaction()` asked the same pool for a second
 * connection. When the pool is full, every such transaction waits for a
 * connection only another of them can release.
 */
export class NestedQueryPoolCheckoutError extends Error {
  constructor() {
    super(
      "Checked out a second connection from a query pool inside a drizzle.transaction() on the same pool, which deadlocks when the pool is full. Pass `tx` down, use `tx.transaction()` for a savepoint, or take session locks from createPostgresLockPool().",
    );
    this.name = "NestedQueryPoolCheckoutError";
  }
}

/**
 * Makes a checkout from `pool` inside a transaction of `drizzleHandle` fail
 * with {@link NestedQueryPoolCheckoutError}.
 *
 * The transaction is recorded inside its callback, after Drizzle has checked
 * out the transaction's own client, so that checkout never trips the guard.
 * A client held through a bare `pool.connect()` is not tracked: its caller's
 * async context cannot be told apart from that of its concurrent siblings.
 */
export function installNestedCheckoutGuard<TSchema extends Record<string, unknown>>(
  pool: Pool,
  drizzleHandle: NodePgDatabase<TSchema>,
): void {
  refuseNestedCheckouts(pool);
  const runTransaction = drizzleHandle.transaction.bind(drizzleHandle);
  drizzleHandle.transaction = async function guardedTransaction<T>(
    work: (tx: PgTransaction<NodePgQueryResultHKT, TSchema, ExtractTablesWithRelations<TSchema>>) => Promise<T>,
    config?: PgTransactionConfig,
  ): Promise<T> {
    const held: HeldTransaction = { pool, outer: heldTransaction.getStore(), open: true };
    try {
      // `async` so a lazy query `work` returns is started in here, not by Drizzle's `await`.
      return await runTransaction((tx) => heldTransaction.run(held, async () => work(tx)), config);
    } finally {
      held.open = false;
    }
  };
}

function refuseNestedCheckouts(pool: Pool): void {
  const checkOut = pool.connect.bind(pool);
  function guardedConnect(): Promise<PoolClient>;
  function guardedConnect(callback: CheckoutCallback): void;
  function guardedConnect(callback?: CheckoutCallback): Promise<PoolClient> | void {
    if (!holdsConnectionOf(pool)) {
      if (callback === undefined) return checkOut();
      checkOut(callback);
      return undefined;
    }
    const error = new NestedQueryPoolCheckoutError();
    if (callback === undefined) return Promise.reject(error);
    callback(error, undefined, () => undefined);
    return undefined;
  }
  pool.connect = guardedConnect;
}

function holdsConnectionOf(pool: Pool): boolean {
  let held = heldTransaction.getStore();
  while (held !== undefined) {
    if (held.open && held.pool === pool) return true;
    held = held.outer;
  }
  return false;
}
