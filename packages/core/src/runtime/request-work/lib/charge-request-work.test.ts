/**
 * What: charging a call never changes what the caller sees, and a failure is
 * charged like a success.
 * Why: these wrappers sit directly in the path of every database statement and
 * every permission check. A wrapper that swallowed a rejection, altered an
 * error, or skipped the slow-then-failed case would corrupt both the stack
 * traces and the very numbers the columns exist to report.
 */

import { describe, expect, it } from "vitest";

import { chargeAuthorizationCheck, chargeDatabaseQuery } from "./charge-request-work.js";
import { captureDatabaseQueryCharge, measureWork, type RequestWorkTally } from "./request-work-tally.js";

describe("charging request work", () => {
  it("returns the call's value untouched", async () => {
    const { result } = await measureWork(async () => chargeDatabaseQuery(() => ({ rows: [1, 2, 3] })));

    expect(result).toEqual({ rows: [1, 2, 3] });
  });

  it("charges a query that succeeded", async () => {
    const { tally } = await measureWork(async () => {
      await chargeDatabaseQuery(() => undefined);
      await chargeDatabaseQuery(() => undefined);
    });

    expect(tally.dbQueryCount).toBe(2);
    expect(tally.dbMs).toBeGreaterThanOrEqual(0);
  });

  it("charges a query that failed, and rethrows the original error", async () => {
    // A statement that ran for 800ms and then threw still cost the request
    // 800ms. Dropping it would make the slowest requests look the cheapest.
    const failure = new Error("deadlock detected");

    const { tally } = await measureWork(async () => {
      await expect(
        chargeDatabaseQuery(() => {
          throw failure;
        }),
      ).rejects.toBe(failure);
    });

    expect(tally.dbQueryCount).toBe(1);
  });

  it("charges authorization calls separately from queries", async () => {
    const { tally } = await measureWork(async () => {
      await chargeDatabaseQuery(() => undefined);
      await chargeAuthorizationCheck(() => true);
      await chargeAuthorizationCheck(() => false);
    });

    expect(tally).toMatchObject({ dbQueryCount: 1, authzCheckCount: 2 });
  });

  it("charges an authorization call that failed", async () => {
    const failure = new Error("spicedb unavailable");

    const { tally } = await measureWork(async () => {
      await expect(
        chargeAuthorizationCheck(() => {
          throw failure;
        }),
      ).rejects.toBe(failure);
    });

    expect(tally.authzCheckCount).toBe(1);
  });

  it("is inert outside a request", async () => {
    await expect(chargeDatabaseQuery(() => "fine")).resolves.toBe("fine");
    await expect(chargeAuthorizationCheck(() => chargeDatabaseQuery(() => "fine"))).resolves.toBe("fine");
  });
});

describe("queries an authorization call runs", () => {
  it("are charged as the check, not as application queries", async () => {
    const { tally } = await measureWork(async () => {
      await Promise.all([
        chargeDatabaseQuery(() => undefined),
        chargeAuthorizationCheck(async () => {
          await chargeDatabaseQuery(() => undefined);
          await chargeDatabaseQuery(() => undefined);
          return true;
        }),
      ]);
      await chargeDatabaseQuery(() => undefined);
    });

    expect(tally).toMatchObject({ dbQueryCount: 2, authzCheckCount: 1 });
  });

  it("are left out when the call fails, and later queries count again", async () => {
    const { tally } = await measureWork(async () => {
      await expect(
        chargeAuthorizationCheck(async () => {
          await chargeDatabaseQuery(() => undefined);
          throw new Error("authorization unavailable");
        }),
      ).rejects.toThrow("authorization unavailable");
      await chargeDatabaseQuery(() => undefined);
    });

    expect(tally).toMatchObject({ dbQueryCount: 1, authzCheckCount: 1 });
  });

  it("are left out when the query is lazy and starts only once awaited", async () => {
    // A query builder is a thenable that issues its statement from `then`.
    const lazyQuery = {
      then: (resolve: (allowed: boolean) => void, reject: (reason: unknown) => void) => {
        chargeDatabaseQuery(() => true).then(resolve, reject);
      },
    };

    const { tally } = await measureWork(() => chargeAuthorizationCheck<unknown>(() => lazyQuery));

    expect(tally).toMatchObject({ dbQueryCount: 0, authzCheckCount: 1 });
  });

  it("still count in a measurement opened inside the call", async () => {
    let inner: RequestWorkTally | undefined;
    const { tally: outer } = await measureWork(() =>
      chargeAuthorizationCheck(async () => {
        ({ tally: inner } = await measureWork(() => chargeDatabaseQuery(() => undefined)));
      }),
    );

    expect(inner?.dbQueryCount).toBe(1);
    expect(outer.dbQueryCount).toBe(0);
  });
});

describe("captureDatabaseQueryCharge", () => {
  it("charges the request that issued the statement, from outside its context", async () => {
    let charge: ((elapsedMs: number) => void) | undefined;
    const { tally } = await measureWork(() => {
      charge = captureDatabaseQueryCharge();
    });
    expect(tally.dbQueryCount).toBe(0);

    const { tally: other } = await measureWork(() => charge?.(12));

    expect(tally).toMatchObject({ dbQueryCount: 1, dbMs: 12 });
    expect(other.dbQueryCount).toBe(0);
  });

  it("charges nothing for a statement an authorization call issued", async () => {
    let charge: ((elapsedMs: number) => void) | undefined;
    const { tally } = await measureWork(() =>
      chargeAuthorizationCheck(() => {
        charge = captureDatabaseQueryCharge();
      }),
    );

    charge?.(12);

    expect(tally.dbQueryCount).toBe(0);
  });

  it("does nothing outside a request", () => {
    expect(() => {
      captureDatabaseQueryCharge()(12);
    }).not.toThrow();
  });
});
