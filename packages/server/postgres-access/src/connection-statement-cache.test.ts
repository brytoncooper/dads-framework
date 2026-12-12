import { describe, expect, it } from "vitest";
import { ConnectionStatementCache, RETIRED_BUDGET_MULTIPLE } from "./connection-statement-cache.js";
import { resolvePreparedCheckLimits } from "./prepared-statement-limits.js";

const named = (sequence: number) => `s${String(sequence)}`;

function cache(limits: Parameters<typeof resolvePreparedCheckLimits>[0] = {}) {
  return new ConnectionStatementCache(resolvePreparedCheckLimits(limits), named);
}

describe("ConnectionStatementCache", () => {
  it("keys names by full SQL text and refreshes recency on reuse", () => {
    const statements = cache({ maxStatementsPerConnection: 2 });
    expect(statements.admit("SELECT 1")).toEqual({ kind: "named", name: "s0", evicted: [] });
    expect(statements.admit("SELECT 2")).toEqual({ kind: "named", name: "s1", evicted: [] });
    expect(statements.admit("SELECT 1")).toEqual({ kind: "named", name: "s0", evicted: [] });
    // SELECT 2 is now least recently used.
    expect(statements.admit("SELECT 3")).toEqual({ kind: "named", name: "s2", evicted: ["s1"] });
    expect(statements.stats).toEqual({ statements: 2, bytes: 16, retiredBytes: 8, closed: false });
  });

  it("never reuses a name after eviction and readmission", () => {
    const statements = cache({ maxStatementsPerConnection: 1 });
    expect(statements.admit("SELECT 1")).toMatchObject({ name: "s0" });
    expect(statements.admit("SELECT 2")).toEqual({ kind: "named", name: "s1", evicted: ["s0"] });
    expect(statements.admit("SELECT 1")).toEqual({ kind: "named", name: "s2", evicted: ["s1"] });
  });

  it("evicts by total bytes, oldest first, until the new text fits", () => {
    const statements = cache({ maxStatementBytes: 10, maxBytesPerConnection: 30 });
    const text = (index: number) => `SELECT ${String(index)}`.padEnd(10, " ");
    for (let index = 0; index < 3; index += 1) statements.admit(text(index));
    expect(statements.admit(text(3))).toEqual({ kind: "named", name: "s3", evicted: ["s0"] });
    expect(statements.stats.bytes).toBe(30);
  });

  it("counts UTF-8 bytes and runs oversized text unnamed", () => {
    const statements = cache({ maxStatementBytes: 8 });
    expect(statements.admit("SELECT 1")).toMatchObject({ kind: "named" });
    expect(statements.admit("é".repeat(5))).toEqual({ kind: "unnamed" });
    expect(statements.stats.statements).toBe(1);
  });

  it("stops admitting new text once retired names reach their budget, keeping resident names", () => {
    const statements = cache({ maxStatementBytes: 10, maxStatementsPerConnection: 1, maxBytesPerConnection: 10 });
    const text = (index: number) => `SELECT ${String(index).padStart(3, "0")}`;
    for (let index = 0; index < RETIRED_BUDGET_MULTIPLE; index += 1) statements.admit(text(index));
    expect(statements.exhausted).toBe(false);
    statements.admit(text(RETIRED_BUDGET_MULTIPLE));
    expect(statements.exhausted).toBe(true);
    expect(statements.stats.retiredBytes).toBe(RETIRED_BUDGET_MULTIPLE * 10);
    expect(statements.admit(text(99))).toEqual({ kind: "unnamed" });
    // The resident statement keeps its name.
    expect(statements.admit(text(RETIRED_BUDGET_MULTIPLE))).toEqual({
      kind: "named",
      name: `s${String(RETIRED_BUDGET_MULTIPLE)}`,
      evicted: [],
    });
  });

  it("never sends one name for two texts, even if the namer collides", () => {
    const statements = new ConnectionStatementCache(resolvePreparedCheckLimits(), () => "same");
    expect(statements.admit("SELECT 1")).toEqual({ kind: "named", name: "same", evicted: [] });
    expect(statements.admit("SELECT 2")).toEqual({ kind: "unnamed" });
    expect(statements.admit("SELECT 1")).toEqual({ kind: "named", name: "same", evicted: [] });
  });

  it("names nothing once closed", () => {
    const statements = cache();
    statements.admit("SELECT 1");
    statements.close();
    expect(statements.admit("SELECT 1")).toEqual({ kind: "unnamed" });
    expect(statements.admit("SELECT 2")).toEqual({ kind: "unnamed" });
  });

  it("rejects limits that cannot admit a statement", () => {
    expect(() => resolvePreparedCheckLimits({ maxStatementsPerConnection: 0 })).toThrow(/positive integer/);
    expect(() => resolvePreparedCheckLimits({ maxStatementBytes: 1.5 })).toThrow(/positive integer/);
    expect(() => resolvePreparedCheckLimits({ maxStatementBytes: 10, maxBytesPerConnection: 5 })).toThrow(
      /cannot exceed/,
    );
  });
});
