import { randomBytes } from "node:crypto";
import { ConnectionStatementCache } from "./connection-statement-cache.js";
import type { PostgresAccessExecutor } from "./postgres-options.js";
import type { PostgresQuery, PostgresQueryResult } from "./postgres-types.js";
import { resolvePreparedCheckLimits, type PreparedCheckLimits } from "./prepared-statement-limits.js";

export type { PreparedCheckLimits };

type NamedQuery = PostgresQuery & { readonly name?: string };

/** One connection: a checked-out `pg.PoolClient`, or any single-session executor. */
type NamedStatementConnection = {
  query(query: NamedQuery): PromiseLike<PostgresQueryResult>;
};

type ErrorListener = (error: Error) => void;

/** A `pg.PoolClient`; its socket errors arrive as events, which `pool.query` also listens for. */
type CheckedOutConnection = NamedStatementConnection & {
  release(destroy?: Error | boolean): void;
  on?(event: "error", listener: ErrorListener): unknown;
  removeListener?(event: "error", listener: ErrorListener): unknown;
};

/** A `pg.Pool`: every check checks out one connection so its statements are tracked. */
type NamedStatementPool = NamedStatementConnection & {
  connect(): PromiseLike<CheckedOutConnection>;
};

type NamedStatementExecutor = NamedStatementConnection | CheckedOutConnection | NamedStatementPool;

type StatementNamer = (sequence: number) => string;

const preparedExecutors = new WeakMap<NamedStatementExecutor, PostgresAccessExecutor>();
/** Shared by every wrapper, so two wrappers over one connection agree on its names. */
const connectionCaches = new WeakMap<object, ConnectionStatementCache>();
/** Distinguishes this module instance's names from any other copy on the same connection. */
const PROCESS_TOKEN = randomBytes(6).toString("hex");

/**
 * Opt in to named check plans on a node-postgres pool or checked-out client.
 * Statements are tracked per connection with least-recently-used eviction
 * (`DEALLOCATE`) under `limits`; the first call for an executor fixes them.
 */
export function preparePostgresChecks(
  pool: NamedStatementExecutor,
  limits: Partial<PreparedCheckLimits> = {},
): PostgresAccessExecutor {
  const existing = preparedExecutors.get(pool);
  if (existing !== undefined) return existing;
  const executor = createPreparedCheckExecutor(pool, resolvePreparedCheckLimits(limits), defaultStatementName);
  preparedExecutors.set(pool, executor);
  return executor;
}

/** Internal seam: tests substitute the namer to prove a colliding name is never sent. */
export function createPreparedCheckExecutor(
  target: NamedStatementExecutor,
  limits: PreparedCheckLimits,
  nameFor: StatementNamer,
): PostgresAccessExecutor {
  const cacheFor = (connection: object): ConnectionStatementCache => {
    let cache = connectionCaches.get(connection);
    if (cache === undefined) {
      cache = new ConnectionStatementCache(limits, nameFor);
      connectionCaches.set(connection, cache);
    }
    return cache;
  };
  return {
    query: (query) => target.query(query),
    queryCheck: isPool(target)
      ? (query) => checkOnPooledConnection(target, query, cacheFor)
      : (query) => checkOnConnection(target, cacheFor(target), query),
  };
}

/** Statement bytes and counts tracked for one connection; undefined before its first check. */
export function preparedStatementStats(connection: object): ConnectionStatementCache["stats"] | undefined {
  return connectionCaches.get(connection)?.stats;
}

export function isPreparedCheckExecutorForPool(
  pool: NamedStatementExecutor,
  executor: PostgresAccessExecutor,
): boolean {
  return preparedExecutors.get(pool) === executor;
}

function defaultStatementName(sequence: number): string {
  return `dad_check_${PROCESS_TOKEN}_${sequence.toString(36)}`;
}

/**
 * A pool hands out connections; a checked-out client (`release`) or a direct
 * `pg.Client` (`processID`, which pg sets in its constructor) is one connection.
 */
function isPool(target: NamedStatementExecutor): target is NamedStatementPool {
  return (
    "connect" in target && typeof target.connect === "function" && !("release" in target) && !("processID" in target)
  );
}

async function checkOnPooledConnection(
  pool: NamedStatementPool,
  query: PostgresQuery,
  cacheFor: (connection: object) => ConnectionStatementCache,
): Promise<PostgresQueryResult> {
  const connection = await pool.connect();
  const cache = cacheFor(connection);
  // As `pool.query` does: a socket error while checked out rejects this check
  // instead of surfacing as an unhandled `error` event. The listener stays
  // attached until release, and the first error releases the connection at
  // once, so a second event from the same dying socket (pg can emit both the
  // server's FATAL and "Connection terminated unexpectedly") always reaches
  // either this listener or the pool's own.
  let released = false;
  const release = (destroy: Error | boolean): void => {
    if (released) return;
    released = true;
    connection.removeListener?.("error", onError);
    connection.release(destroy);
  };
  let socketError: ErrorListener | undefined;
  const onError: ErrorListener = (error) => {
    release(error);
    socketError?.(error);
  };
  connection.on?.("error", onError);
  let result: PostgresQueryResult;
  try {
    result = await Promise.race([
      checkOnConnection(connection, cache, query),
      new Promise<never>((_, reject) => {
        socketError = reject;
      }),
    ]);
  } catch (error) {
    // A failed check never returns its connection to the pool.
    release(error instanceof Error ? error : true);
    throw error;
  }
  // A connection whose server-side statements are unknown (a failed
  // DEALLOCATE) is closed rather than reused.
  release(cache.stats.closed);
  return result;
}

async function checkOnConnection(
  connection: NamedStatementConnection,
  cache: ConnectionStatementCache,
  query: PostgresQuery,
): Promise<PostgresQueryResult> {
  const admission = cache.admit(query.text);
  if (admission.kind === "unnamed") return connection.query(query);
  // Enqueue the evictions and the check together: the driver runs one
  // connection's queries in order, so no other caller can interleave.
  const deallocations = admission.evicted.map((name) =>
    connection.query({
      text: `DEALLOCATE "${name}"`,
      ...(query.query_timeout === undefined ? {} : { query_timeout: query.query_timeout }),
    }),
  );
  const pending = connection.query({ ...query, name: admission.name });
  const [settled, outcome] = await Promise.all([Promise.allSettled(deallocations), settle(pending)]);
  // A failed DEALLOCATE or named query leaves this connection's server-side
  // statements unknown, so it stops naming statements.
  if (outcome.status === "rejected" || settled.some((entry) => entry.status === "rejected")) cache.close();
  if (outcome.status === "rejected") throw outcome.reason;
  return outcome.value;
}

function settle<Value>(pending: PromiseLike<Value>): Promise<PromiseSettledResult<Value>> {
  return Promise.resolve(pending).then(
    (value): PromiseSettledResult<Value> => ({ status: "fulfilled", value }),
    (reason: unknown): PromiseSettledResult<Value> => ({ status: "rejected", reason }),
  );
}
