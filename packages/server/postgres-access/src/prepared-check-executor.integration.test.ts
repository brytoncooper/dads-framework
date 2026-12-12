import { startUnmigratedTestPostgres, type TestPostgres } from "@dads-framework/postgres/testing";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPreparedCheckExecutor, preparedStatementStats } from "./prepared-check-executor.js";
import { resolvePreparedCheckLimits } from "./prepared-statement-limits.js";

/**
 * The driver remembers every statement name it parsed and offers no way to
 * forget one, so these tests prove against a real server that eviction,
 * DEALLOCATE, and readmission keep every answer bound to its own SQL text.
 */
describe("prepared checks on a real connection", () => {
  let postgres: TestPostgres;

  beforeAll(async () => {
    postgres = await startUnmigratedTestPostgres({ attributed: false, maxConnections: 1 });
  });

  afterAll(async () => {
    await postgres.stop();
  });

  const shape = (index: number) => `SELECT ($1::text = '${String(index)}') AS allowed /* shape ${String(index)} */`;

  async function namedStatements(): Promise<ReadonlyMap<string, string>> {
    const result = await postgres.pool.query<{ name: string; statement: string }>(
      "SELECT name, statement FROM pg_prepared_statements WHERE name LIKE 'dad_it_%'",
    );
    return new Map(result.rows.map((row) => [row.name, row.statement]));
  }

  /** Statement tracking is per connection, so each test starts on a new one. */
  async function freshClient() {
    const used = await postgres.pool.connect();
    used.release(true);
    return postgres.pool.connect();
  }

  it("answers every shape correctly through eviction and readmission on one pooled connection", async () => {
    const limits = resolvePreparedCheckLimits({ maxStatementsPerConnection: 3 });
    const executor = createPreparedCheckExecutor(postgres.pool, limits, (sequence) => `dad_it_${String(sequence)}`);
    const check = executor.queryCheck?.bind(executor);
    if (check === undefined) throw new Error("Expected named checks");

    for (let round = 0; round < 4; round += 1) {
      for (let index = 0; index < 7; index += 1) {
        for (const candidate of [index, index + 1]) {
          const result = await check({ text: shape(index), values: [String(candidate)] });
          expect(result.rows).toEqual([{ allowed: candidate === index }]);
        }
        const statements = await namedStatements();
        expect(statements.size).toBeLessThanOrEqual(3);
        // Every retained server-side name still holds exactly the text it was issued for.
        for (const [, statement] of statements) expect(statement).toMatch(/^SELECT \(\$1::text = '\d'\)/);
        expect([...statements.values()]).toContain(shape(index));
      }
    }
  });

  it("keeps a statement prepared inside a rolled-back transaction usable", async () => {
    const client = await freshClient();
    try {
      const executor = createPreparedCheckExecutor(
        client,
        resolvePreparedCheckLimits(),
        (sequence) => `dad_tx_${String(sequence)}`,
      );
      const check = executor.queryCheck?.bind(executor);
      if (check === undefined) throw new Error("Expected named checks");
      await client.query("BEGIN");
      expect((await check({ text: shape(1), values: ["1"] })).rows).toEqual([{ allowed: true }]);
      await client.query("ROLLBACK");
      expect((await check({ text: shape(1), values: ["2"] })).rows).toEqual([{ allowed: false }]);
      expect(preparedStatementStats(client)).toMatchObject({ statements: 1, closed: false });
    } finally {
      client.release(true);
    }
  });

  it("answers inside an aborted transaction with the transaction's error and stops naming", async () => {
    const client = await freshClient();
    try {
      const executor = createPreparedCheckExecutor(
        client,
        resolvePreparedCheckLimits({ maxStatementsPerConnection: 1 }),
        (sequence) => `dad_abort_${String(sequence)}`,
      );
      const check = executor.queryCheck?.bind(executor);
      if (check === undefined) throw new Error("Expected named checks");
      await check({ text: shape(1), values: ["1"] });
      await client.query("BEGIN");
      await expect(client.query("SELECT 1/0")).rejects.toThrow();
      await expect(check({ text: shape(2), values: ["2"] })).rejects.toThrow(/aborted/);
      await client.query("ROLLBACK");
      expect(preparedStatementStats(client)?.closed).toBe(true);
      expect((await check({ text: shape(2), values: ["2"] })).rows).toEqual([{ allowed: true }]);
    } finally {
      client.release(true);
    }
  });
  it("rejects a check whose pooled backend is terminated, without an unhandled error", async () => {
    // A plain pg Pool: no listeners from the test pool helpers.
    const pool = new Pool({ connectionString: postgres.connectionString, max: 1 });
    pool.on("error", () => undefined);
    try {
      const executor = createPreparedCheckExecutor(pool, resolvePreparedCheckLimits(), (n) => `dad_kill_${String(n)}`);
      const check = executor.queryCheck?.bind(executor);
      if (check === undefined) throw new Error("Expected named checks");
      const pending = check({ text: "SELECT pg_sleep(10) IS NULL AS allowed" });
      // Attach the assertion before awaiting the kill: the check can reject
      // before the kill query returns, and an unobserved rejection is reported.
      const rejected = expect(pending).rejects.toThrow();
      for (let attempt = 0; attempt < 50; attempt += 1) {
        const killed = await postgres.pool.query<{ killed: boolean }>(
          "SELECT pg_terminate_backend(pid) AS killed FROM pg_stat_activity WHERE query LIKE 'SELECT pg_sleep(10)%' AND pid <> pg_backend_pid()",
        );
        if (killed.rows.length > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await rejected;
      // The pool replaces the destroyed connection and keeps answering.
      expect((await check({ text: shape(3), values: ["3"] })).rows).toEqual([{ allowed: true }]);
    } finally {
      await pool.end();
    }
  });
});
