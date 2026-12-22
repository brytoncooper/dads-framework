/**
 * One query under a statement timeout of its own.
 *
 * A full-table anti-join outlives the timeout a pool sets for interactive
 * work. The override is transaction-local, so it needs one connection held
 * from `BEGIN` to `COMMIT`, and the connection goes back to the pool with the
 * timeout it came with.
 */

/** Executes the reconciliation query through an application-owned connection. */
export type CrossDomainReferenceQueryClient = {
  query(text: string, values: string[]): Promise<{ readonly rows: readonly unknown[] }>;
};

/** One connection checked out of a pool. `release(true)` discards it. */
export type CrossDomainReferenceConnection = CrossDomainReferenceQueryClient & {
  release(destroy?: boolean): void;
};

/** A pool that can hand out one connection, which a statement timeout needs. A `pg` pool is one. */
export type CrossDomainReferencePool = CrossDomainReferenceQueryClient & {
  connect(): Promise<CrossDomainReferenceConnection>;
};

/** The largest `statement_timeout` Postgres stores. */
const MAX_STATEMENT_TIMEOUT_MS = 2_147_483_647;

/** `pool`, with every query it runs allowed `statementTimeoutMs`. */
export function withStatementTimeout(
  pool: CrossDomainReferenceQueryClient,
  statementTimeoutMs: number,
): CrossDomainReferenceQueryClient {
  // Zero is refused as well: to Postgres it means no timeout at all.
  if (
    !Number.isInteger(statementTimeoutMs) ||
    statementTimeoutMs < 1 ||
    statementTimeoutMs > MAX_STATEMENT_TIMEOUT_MS
  ) {
    throw new RangeError(
      `statementTimeoutMs must be a whole number of milliseconds from 1 to ${String(MAX_STATEMENT_TIMEOUT_MS)}, got ${String(statementTimeoutMs)}`,
    );
  }
  if (!isPool(pool)) {
    throw new TypeError("statementTimeoutMs requires a pool that can connect, not a bare query client");
  }
  return { query: (text, values) => queryWithStatementTimeout(pool, statementTimeoutMs, text, values) };
}

function isPool(client: CrossDomainReferenceQueryClient): client is CrossDomainReferencePool {
  return "connect" in client && typeof client.connect === "function";
}

async function queryWithStatementTimeout(
  pool: CrossDomainReferencePool,
  statementTimeoutMs: number,
  text: string,
  values: string[],
): Promise<{ readonly rows: readonly unknown[] }> {
  const connection = await pool.connect();
  let destroy = false;
  try {
    await connection.query("BEGIN", []);
    await connection.query("SELECT set_config('statement_timeout', $1, true)", [String(statementTimeoutMs)]);
    const result = await connection.query(text, values);
    await connection.query("COMMIT", []);
    return result;
  } catch (error) {
    // A connection that cannot roll back would carry its open transaction to the next caller.
    destroy = await connection.query("ROLLBACK", []).then(
      () => false,
      () => true,
    );
    throw error;
  } finally {
    connection.release(destroy);
  }
}
