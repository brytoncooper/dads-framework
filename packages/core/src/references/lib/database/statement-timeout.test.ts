/**
 * What: a statement timeout is set for one reference's query and for nothing
 * else, and an unusable one is refused before anything runs.
 * Why: a pooled connection returned with a five-minute timeout, or with an open
 * transaction, hands both to whichever request checks it out next.
 */
import { describe, expect, it } from "vitest";

import { CheckCrossDomainReferences } from "../queries/check-cross-domain-references.query.js";
import { checkCrossDomainReferences } from "./check-cross-domain-references.js";

const REFERENCE = {
  id: "documents.owner_id",
  consumerDomain: "documents",
  consumerTable: "documents",
  consumerColumn: "owner_id",
  providerDomain: "owners",
  providerTable: "owners",
  providerColumn: "id",
  classification: "live-association",
} as const;

const SET_TIMEOUT = "SELECT set_config('statement_timeout', $1, true)";

/** A pool that records every statement and where it ran, and fails the ones it is told to. */
function recordingPool(failing: readonly string[] = []) {
  const statements: string[] = [];
  const timeouts: string[][] = [];
  const releases: (boolean | undefined)[] = [];
  const run = (where: string) => (text: string, values: string[]) => {
    const statement = text.startsWith("SELECT referencing") ? "SCAN" : text;
    statements.push(`${where}:${statement}`);
    if (text === SET_TIMEOUT) timeouts.push(values);
    if (failing.includes(statement)) return Promise.reject(new Error(`${statement} failed`));
    return Promise.resolve({ rows: statement === "SCAN" ? [{ value: "absent", occurrences: 2 }] : [] });
  };
  return {
    statements,
    timeouts,
    releases,
    query: run("pool"),
    connect: () =>
      Promise.resolve({ query: run("connection"), release: (destroy?: boolean) => void releases.push(destroy) }),
  };
}

describe("checkCrossDomainReferences statementTimeoutMs", () => {
  it("leaves the pool's own timeout in force when absent", async () => {
    const pool = recordingPool();

    await checkCrossDomainReferences(pool, [REFERENCE]);
    await checkCrossDomainReferences(pool, [REFERENCE], {});

    expect(pool.statements).toEqual(["pool:SCAN", "pool:SCAN"]);
  });

  it("scopes the timeout to one transaction on one connection, and returns it clean", async () => {
    const pool = recordingPool();

    const findings = await checkCrossDomainReferences(pool, [REFERENCE], { statementTimeoutMs: 300_000 });

    expect(findings).toMatchObject([{ rows: 2, sampleIds: ["absent"] }]);
    expect(pool.statements).toEqual([
      "connection:BEGIN",
      `connection:${SET_TIMEOUT}`,
      "connection:SCAN",
      "connection:COMMIT",
    ]);
    expect(pool.timeouts).toEqual([["300000"]]);
    expect(pool.releases).toEqual([false]);
  });

  it("rolls back and names the reference when the scan fails", async () => {
    const pool = recordingPool(["SCAN"]);

    await expect(checkCrossDomainReferences(pool, [REFERENCE], { statementTimeoutMs: 1 })).rejects.toThrow(
      /`documents\.owner_id` could not be checked.*SCAN failed/,
    );
    expect(pool.statements.at(-1)).toBe("connection:ROLLBACK");
    expect(pool.releases).toEqual([false]);
  });

  it("discards a connection that cannot roll back", async () => {
    const pool = recordingPool(["SCAN", "ROLLBACK"]);

    await expect(checkCrossDomainReferences(pool, [REFERENCE], { statementTimeoutMs: 1 })).rejects.toThrow(
      "SCAN failed",
    );
    expect(pool.releases).toEqual([true]);
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2_147_483_648])(
    "refuses %s before running anything",
    async (statementTimeoutMs) => {
      const pool = recordingPool();

      await expect(checkCrossDomainReferences(pool, [REFERENCE], { statementTimeoutMs })).rejects.toThrow(
        /statementTimeoutMs must be a whole number of milliseconds from 1 to 2147483647/,
      );
      expect(pool.statements).toEqual([]);
    },
  );
});

describe("CheckCrossDomainReferences statementTimeoutMs", () => {
  it("applies the timeout it was composed with, and none when it was not", async () => {
    const timed = recordingPool();
    const untimed = recordingPool();

    await new CheckCrossDomainReferences({
      pool: timed,
      references: [REFERENCE],
      statementTimeoutMs: 300_000,
    }).execute();
    await new CheckCrossDomainReferences({ pool: untimed, references: [REFERENCE] }).execute();

    expect(timed.timeouts).toEqual([["300000"]]);
    expect(untimed.statements).toEqual(["pool:SCAN"]);
  });
});
