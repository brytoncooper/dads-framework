/**
 * The retention sweeps delete in bounded statements. This drives both real
 * writers over a node-postgres client whose `query` is an in-memory stand-in,
 * so it proves the SQL issued, the bound parameters, and the running total.
 */
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { describe, expect, it } from "vitest";

import { DEFAULT_AUDIT_PRUNE_BATCH_SIZE, type PruneBatchOptions } from "./delete-in-batches.js";
import { DrizzleClientDiagnosticWriter } from "./drizzle-client-diagnostic-writer.js";
import { DrizzleRequestLogWriter } from "./drizzle-request-log-writer.js";

type Statement = { readonly text: string; readonly values: unknown };

const cutoff = new Date("2026-01-01T00:00:00.000Z");

/** A client holding `eligible` prunable rows; each statement removes up to its bound limit. */
function fakeDatabase(eligible: number) {
  const statements: Statement[] = [];
  const batches: number[] = [];
  let remaining = eligible;
  const client = new pg.Client();
  Object.defineProperty(client, "query", {
    value: (query: { readonly text: string }, values: readonly unknown[]) => {
      statements.push({ text: query.text, values });
      const removed = Math.min(remaining, Number(values.at(-1)));
      remaining -= removed;
      batches.push(removed);
      return Promise.resolve({ rows: Array.from({ length: removed }, () => ["row"]) });
    },
  });
  return { db: drizzle(client), statements, batches };
}

const writers = [
  { table: "request_log", key: "request_id", Writer: DrizzleRequestLogWriter },
  { table: "client_diagnostic_events", key: "id", Writer: DrizzleClientDiagnosticWriter },
];

describe.each(writers)("$table retention sweep", ({ table, key, Writer }) => {
  async function prune(eligible: number, options?: PruneBatchOptions) {
    const database = fakeDatabase(eligible);
    const total = await new Writer(database.db).deleteRecordedBefore(cutoff, options);
    return { ...database, total };
  }

  it("deletes across several batches and returns the exact total", async () => {
    const { total, batches } = await prune(12, { batchSize: 5 });

    expect(batches).toEqual([5, 5, 2]);
    expect(total).toBe(12);
  });

  it("issues one more statement when the rows are an exact multiple of the batch size", async () => {
    const { total, batches } = await prune(10, { batchSize: 5 });

    expect(batches).toEqual([5, 5, 0]);
    expect(total).toBe(10);
  });

  it("stops after one statement when nothing is eligible", async () => {
    const { total, batches } = await prune(0);

    expect(batches).toEqual([0]);
    expect(total).toBe(0);
  });

  it("bounds each delete by primary key, oldest first, with a default limit of 5000", async () => {
    const { statements } = await prune(0);

    expect(DEFAULT_AUDIT_PRUNE_BATCH_SIZE).toBe(5_000);
    expect(statements).toEqual([
      {
        text:
          `delete from "${table}" where "${table}"."${key}" in ` +
          `(select "${key}" from "${table}" where "${table}"."recorded_at" < $1 ` +
          `order by "${table}"."recorded_at" limit $2) returning "${key}"`,
        values: [cutoff.toISOString(), 5_000],
      },
    ]);
  });

  it("stops at maxBatches even when every batch comes back full", async () => {
    const { total, batches } = await prune(100, { batchSize: 5, maxBatches: 3 });

    expect(batches).toEqual([5, 5, 5]);
    expect(total).toBe(15);
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1])(
    "rejects a batchSize or maxBatches of %s before issuing SQL",
    async (value) => {
      const { db, statements } = fakeDatabase(1);
      const writer = new Writer(db);

      await expect(writer.deleteRecordedBefore(cutoff, { batchSize: value })).rejects.toThrow(/batchSize/u);
      await expect(writer.deleteRecordedBefore(cutoff, { maxBatches: value })).rejects.toThrow(/maxBatches/u);
      expect(statements).toEqual([]);
    },
  );
});
