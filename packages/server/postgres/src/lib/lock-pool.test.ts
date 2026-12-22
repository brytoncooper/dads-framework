/** The lock pool is bounded, fails fast when full, and never times out a lock. */
import type { Pool } from "pg";
import { describe, expect, expectTypeOf, it, vi } from "vitest";

import { createPostgresLockPool, LOCK_POOL_BRAND, type LockPool } from "./lock-pool.js";

const connectionString = "postgres://nobody:nope@127.0.0.1:1/void";

describe("createPostgresLockPool", () => {
  it("is bounded and sends none of the query pool's session timeouts", async () => {
    const lock = createPostgresLockPool({ connectionString }, { error: vi.fn() });

    expect(lock.pool.options).toMatchObject({ max: 10, connectionTimeoutMillis: 5_000 });
    expect(lock.pool.options).not.toHaveProperty("statement_timeout");
    expect(lock.pool.options).not.toHaveProperty("idle_in_transaction_session_timeout");
    await lock.close();
  });

  it("takes its size and wait from the options, and closes twice safely", async () => {
    const lock = createPostgresLockPool(
      { connectionString, maxConnections: 2, connectionTimeoutMillis: 250 },
      { error: vi.fn() },
    );

    expect(lock.pool.options).toMatchObject({ max: 2, connectionTimeoutMillis: 250 });
    await lock.close();
    await expect(lock.close()).resolves.toBeUndefined();
    expect(lock.pool.ended).toBe(true);
  });

  it("refuses a wait that is not a whole number of milliseconds", () => {
    expect(() => createPostgresLockPool({ connectionString, connectionTimeoutMillis: -1 }, { error: vi.fn() })).toThrow(
      /connectionTimeoutMillis/,
    );
  });

  it("logs a dropped idle connection rather than leaving the error unlistened", async () => {
    const error = vi.fn();
    const lock = createPostgresLockPool({ connectionString }, { error });
    const dropped = new Error("connection dropped");

    lock.pool.emit("error", dropped);

    expect(error).toHaveBeenCalledWith({ event: "database.idle-client-error", err: dropped }, expect.any(String));
    await lock.close();
  });

  it("is a type of its own, so an ordinary pool is refused where a lock pool is asked for", async () => {
    const lock = createPostgresLockPool({ connectionString }, { error: vi.fn() });

    expect(lock.pool[LOCK_POOL_BRAND]).toBe(true);
    expectTypeOf<LockPool>().toExtend<Pool>();
    expectTypeOf<Pool>().not.toExtend<LockPool>();
    await lock.close();
  });
});
