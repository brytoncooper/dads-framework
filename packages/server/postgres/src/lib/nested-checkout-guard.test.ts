/**
 * What: a checkout inside `drizzle.transaction()` on the same pool fails, and
 * nothing else does.
 * Why: the guard is on by default outside production, so a false alarm breaks
 * a correct application's tests while a miss leaves the deadlock for
 * production to find.
 */
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client, Pool, type PoolClient } from "pg";
import { describe, expect, it, vi } from "vitest";

import { systemActor } from "@dads-framework/core/audit-actor";

import { AUDIT_ACTOR_STAMP_SQL, checkOutStampedClient } from "./attributed-pool.js";
import { installNestedCheckoutGuard, NestedQueryPoolCheckoutError } from "./nested-checkout-guard.js";

type CheckoutCallback = (
  error: Error | undefined,
  client: PoolClient | undefined,
  release: (releaseError?: Error | boolean) => void,
) => void;

function isCallback(value: unknown): value is (error: undefined, result: unknown) => void {
  return typeof value === "function";
}

function statementText(query: unknown): string {
  if (typeof query === "string") return query;
  const named = typeof query === "object" && query !== null && "text" in query ? query.text : undefined;
  return typeof named === "string" ? named : "";
}

/** A connected client that answers every statement with no rows. */
class FakePoolClient extends Client implements PoolClient {
  readonly statements: string[] = [];
  readonly release = vi.fn();

  constructor() {
    super();
    Object.defineProperty(this, "query", {
      configurable: true,
      writable: true,
      value: (...args: readonly unknown[]): unknown => {
        this.statements.push(statementText(args[0]));
        const callback = args.at(-1);
        if (!isCallback(callback)) return Promise.resolve({ rows: [] });
        callback(undefined, { rows: [] });
        return undefined;
      },
    });
  }
}

/** A pool that never runs out, so only the guard can refuse a checkout. */
class FakePool extends Pool {
  checkouts = 0;

  constructor(readonly client = new FakePoolClient()) {
    super();
  }

  override connect(): Promise<PoolClient>;
  override connect(callback: CheckoutCallback): void;
  override connect(callback?: CheckoutCallback): Promise<PoolClient> | void {
    this.checkouts += 1;
    if (callback === undefined) return Promise.resolve(this.client);
    callback(undefined, this.client, () => undefined);
    return undefined;
  }
}

function guarded(pool = new FakePool()) {
  const db = drizzle(pool, { schema: {} });
  installNestedCheckoutGuard(pool, db);
  return { pool, db };
}

const nestedCheckouts: readonly [string, (target: ReturnType<typeof guarded>) => Promise<unknown>][] = [
  ["pool.connect()", ({ pool }) => pool.connect()],
  ["pool.query()", ({ pool }) => pool.query("select 1")],
  ["db.transaction()", ({ db }) => db.transaction(() => Promise.resolve())],
];

describe("nested checkout guard", () => {
  it.each(nestedCheckouts)("refuses %s inside a transaction on the same pool", async (_name, checkOut) => {
    const target = guarded();

    await expect(target.db.transaction(() => checkOut(target))).rejects.toBeInstanceOf(NestedQueryPoolCheckoutError);

    expect(target.pool.checkouts).toBe(1);
    expect(target.pool.client.statements).toEqual(["begin", "rollback"]);
    expect(target.pool.client.release).toHaveBeenCalledOnce();
  });

  it("refuses a query on the outer handle, returned unawaited, which Drizzle reports as the cause", async () => {
    const { db } = guarded();

    const failure: unknown = await db.transaction(() => db.execute(sql`select 1`)).catch((error: unknown) => error);

    expect(failure).toHaveProperty("cause", expect.any(NestedQueryPoolCheckoutError));
  });

  it("hands the refusal to a callback-form checkout, with nothing to release", async () => {
    const { pool, db } = guarded();
    const callback = vi.fn<CheckoutCallback>((_error, _client, release) => {
      release();
    });

    await db.transaction(() => {
      pool.connect(callback);
      return Promise.resolve();
    });

    expect(callback).toHaveBeenCalledExactlyOnceWith(
      expect.any(NestedQueryPoolCheckoutError),
      undefined,
      expect.any(Function),
    );
  });

  it("allows the transaction's own statements and savepoints", async () => {
    const { pool, db } = guarded();

    await db.transaction(async (tx) => {
      await tx.execute(sql`select 1`);
      await tx.transaction((savepoint) => savepoint.execute(sql`select 2`));
    });

    expect(pool.checkouts).toBe(1);
    expect(pool.client.statements.at(-1)).toBe("commit");
  });

  it("allows another pool inside the transaction, and still refuses the first pool within that one", async () => {
    const outer = guarded();
    const inner = guarded();

    await outer.db.transaction(() => inner.pool.connect());
    await expect(outer.db.transaction(() => inner.db.transaction(() => outer.pool.connect()))).rejects.toBeInstanceOf(
      NestedQueryPoolCheckoutError,
    );
  });

  it("allows checkouts after a commit, after a rollback, and beside a transaction", async () => {
    const { pool, db } = guarded();

    await db.transaction(() => Promise.resolve());
    await pool.connect();
    await expect(db.transaction(() => Promise.reject(new Error("refused")))).rejects.toThrow("refused");
    await pool.connect();
    await Promise.all([db.transaction((tx) => tx.execute(sql`select 1`)), pool.connect(), pool.query("select 1")]);

    expect(pool.checkouts).toBe(7);
  });

  it("allows work the transaction started that checks out only after it ended", async () => {
    const { pool, db } = guarded();
    let commit = (): void => undefined;
    const committed = new Promise<void>((resolve) => {
      commit = resolve;
    });
    let afterCommit: Promise<unknown> | undefined;

    await db.transaction(() => {
      afterCommit = committed.then(() => pool.query("select 1"));
      return Promise.resolve();
    });
    commit();

    await expect(afterCommit).resolves.toEqual({ rows: [] });
  });

  it("does not mistake the attributed pool's own stamp for a nested checkout", async () => {
    class StampedPool extends FakePool {
      override connect(): Promise<PoolClient>;
      override connect(callback: CheckoutCallback): void;
      override connect(): Promise<PoolClient> {
        this.checkouts += 1;
        return checkOutStampedClient(
          () => Promise.resolve(this.client),
          () => systemActor("test", "test"),
        );
      }
    }
    const { pool, db } = guarded(new StampedPool());

    await db.transaction((tx) => tx.execute(sql`select 1`));

    expect(pool.client.statements).toEqual([AUDIT_ACTOR_STAMP_SQL, "begin", "select 1", "commit"]);
  });
});
