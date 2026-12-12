import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import type { PostgresQuery } from "./postgres-types.js";
import {
  createPreparedCheckExecutor,
  preparePostgresChecks,
  preparedStatementStats,
} from "./prepared-check-executor.js";
import { DEFAULT_PREPARED_CHECK_LIMITS, resolvePreparedCheckLimits } from "./prepared-statement-limits.js";

type Sent = PostgresQuery & { readonly name?: string };

/** One fake connection that records what it receives and answers with its text. */
function fakeConnection(fail: (query: Sent) => boolean = () => false) {
  const sent: Sent[] = [];
  const released: (Error | boolean | undefined)[] = [];
  return {
    sent,
    released,
    query(query: Sent) {
      sent.push(query);
      if (fail(query)) return Promise.reject(new Error(`failed: ${query.text}`));
      return Promise.resolve({ rows: [{ text: query.text }], rowCount: 1 });
    },
    release(destroy?: Error | boolean) {
      released.push(destroy);
    },
  };
}

function requireCheck(executor: ReturnType<typeof preparePostgresChecks>) {
  const check = executor.queryCheck?.bind(executor);
  if (check === undefined) throw new Error("Expected a prepared check executor");
  return check;
}

describe("preparePostgresChecks on one connection", () => {
  it("names stable shapes, keeps values per call, and leaves ordinary queries unnamed", async () => {
    const connection = fakeConnection();
    const executor = preparePostgresChecks(connection);
    expect(preparePostgresChecks(connection)).toBe(executor);
    const check = requireCheck(executor);

    const text = "SELECT $1::text";
    await check({ text, values: ["first"], query_timeout: 100 });
    await check({ text, values: ["second"], query_timeout: 100 });
    await executor.query({ text, values: ["third"] });
    const oversized = { text: `SELECT $1::text /* ${"é".repeat(DEFAULT_PREPARED_CHECK_LIMITS.maxStatementBytes)} */` };
    await check(oversized);

    const name = connection.sent[0]?.name;
    expect(name).toMatch(/^dad_check_[a-f0-9]{12}_0$/);
    expect(connection.sent).toEqual([
      { text, values: ["first"], query_timeout: 100, name },
      { text, values: ["second"], query_timeout: 100, name },
      { text, values: ["third"] },
      oversized,
    ]);
  });

  it("deallocates the least recently used statement before naming a new one", async () => {
    const connection = fakeConnection();
    const check = requireCheck(
      createPreparedCheckExecutor(
        connection,
        resolvePreparedCheckLimits({ maxStatementsPerConnection: 2 }),
        (n) => `s${String(n)}`,
      ),
    );
    await check({ text: "SELECT 1" });
    await check({ text: "SELECT 2" });
    await check({ text: "SELECT 1" });
    await check({ text: "SELECT 3", query_timeout: 50 });
    await check({ text: "SELECT 2" });

    expect(connection.sent.map(({ text, name }) => [text, name])).toEqual([
      ["SELECT 1", "s0"],
      ["SELECT 2", "s1"],
      ["SELECT 1", "s0"],
      ['DEALLOCATE "s1"', undefined],
      ["SELECT 3", "s2"],
      ['DEALLOCATE "s0"', undefined],
      // Readmitted under a fresh name: the driver still remembers s1's text.
      ["SELECT 2", "s3"],
    ]);
    expect(connection.sent[3]).toEqual({ text: 'DEALLOCATE "s1"', query_timeout: 50 });
    expect(preparedStatementStats(connection)).toEqual({ statements: 2, bytes: 16, retiredBytes: 16, closed: false });
  });

  it("never sends a colliding name for a different SQL text", async () => {
    const connection = fakeConnection();
    const check = requireCheck(createPreparedCheckExecutor(connection, DEFAULT_PREPARED_CHECK_LIMITS, () => "same"));
    const allowed = await check({ text: "SELECT true AS allowed" });
    const denied = await check({ text: "SELECT false AS allowed" });
    expect(allowed.rows).toEqual([{ text: "SELECT true AS allowed" }]);
    expect(denied.rows).toEqual([{ text: "SELECT false AS allowed" }]);
    expect(connection.sent).toEqual([
      { text: "SELECT true AS allowed", name: "same" },
      { text: "SELECT false AS allowed" },
    ]);
  });

  it("gives every distinct text on a connection its own default name", async () => {
    const connection = fakeConnection();
    const check = requireCheck(preparePostgresChecks(connection));
    for (let index = 0; index < 200; index += 1) await check({ text: `SELECT ${String(index % 150)}` });
    const nameByText = new Map<string, Set<string>>();
    for (const { text, name } of connection.sent) {
      if (name === undefined) continue;
      const names = nameByText.get(text) ?? new Set<string>();
      names.add(name);
      nameByText.set(text, names);
    }
    const textsByName = new Map<string, string>();
    for (const [text, names] of nameByText) {
      for (const name of names) {
        expect(textsByName.get(name) ?? text).toBe(text);
        textsByName.set(name, text);
      }
    }
    expect(textsByName.size).toBeGreaterThan(150);
  });

  it("stops naming after a failed DEALLOCATE but still answers the check", async () => {
    const connection = fakeConnection((query) => query.text.startsWith("DEALLOCATE"));
    const check = requireCheck(
      createPreparedCheckExecutor(
        connection,
        resolvePreparedCheckLimits({ maxStatementsPerConnection: 1 }),
        (n) => `s${String(n)}`,
      ),
    );
    await check({ text: "SELECT 1" });
    const answer = await check({ text: "SELECT 2" });
    expect(answer.rows).toEqual([{ text: "SELECT 2" }]);
    await check({ text: "SELECT 2" });
    expect(connection.sent.at(-1)).toEqual({ text: "SELECT 2" });
    expect(preparedStatementStats(connection)?.closed).toBe(true);
  });

  it("stops naming after a failed named query and rethrows its error", async () => {
    const connection = fakeConnection((query) => query.text === "SELECT broken");
    const check = requireCheck(preparePostgresChecks(connection));
    await expect(check({ text: "SELECT broken" })).rejects.toThrow("failed: SELECT broken");
    await check({ text: "SELECT 1" });
    expect(connection.sent.at(-1)).toEqual({ text: "SELECT 1" });
  });

  it("shares one connection's names between wrappers over that connection", async () => {
    const connection = fakeConnection();
    const left = requireCheck(
      createPreparedCheckExecutor(connection, DEFAULT_PREPARED_CHECK_LIMITS, (n) => `s${String(n)}`),
    );
    const right = requireCheck(
      createPreparedCheckExecutor(connection, DEFAULT_PREPARED_CHECK_LIMITS, (n) => `s${String(n)}`),
    );
    await left({ text: "SELECT 1" });
    await right({ text: "SELECT 2" });
    expect(connection.sent.map(({ name }) => name)).toEqual(["s0", "s1"]);
  });
});

describe("preparePostgresChecks on a pool", () => {
  function fakePool(connections: ReturnType<typeof fakeConnection>[]) {
    let next = 0;
    const direct: Sent[] = [];
    return {
      direct,
      query(query: Sent) {
        direct.push(query);
        return Promise.resolve({ rows: [], rowCount: 0 });
      },
      connect() {
        const connection = connections[next % connections.length];
        next += 1;
        if (connection === undefined) throw new Error("No fake connection");
        return Promise.resolve(connection);
      },
    };
  }

  it("tracks named statements per connection and returns each connection", async () => {
    const first = fakeConnection();
    const second = fakeConnection();
    const pool = fakePool([first, second]);
    const executor = createPreparedCheckExecutor(pool, DEFAULT_PREPARED_CHECK_LIMITS, (n) => `s${String(n)}`);
    const check = requireCheck(executor);
    await check({ text: "SELECT 1" });
    await check({ text: "SELECT 1" });
    await check({ text: "SELECT 2" });
    await executor.query({ text: "SELECT 3" });

    // Each connection prepares the shape it sees under its own sequence.
    expect(first.sent).toEqual([
      { text: "SELECT 1", name: "s0" },
      { text: "SELECT 2", name: "s1" },
    ]);
    expect(second.sent).toEqual([{ text: "SELECT 1", name: "s0" }]);
    expect([...first.released, ...second.released]).toEqual([false, false, false]);
    expect(pool.direct).toEqual([{ text: "SELECT 3" }]);
  });

  it("keeps a churned connection in the pool, naming only its resident statement", async () => {
    const connection = fakeConnection();
    const limits = resolvePreparedCheckLimits({
      maxStatementBytes: 8,
      maxStatementsPerConnection: 1,
      maxBytesPerConnection: 8,
    });
    const check = requireCheck(createPreparedCheckExecutor(fakePool([connection]), limits, (n) => `s${String(n)}`));
    for (let index = 0; index < 8; index += 1) await check({ text: `SELECT ${String(index)}` });
    expect(connection.released.every((destroy) => destroy === false)).toBe(true);
    // Four retirements fill the retired budget; later shapes run unnamed.
    expect(connection.sent.filter((query) => query.name !== undefined).map(({ name }) => name)).toEqual([
      "s0",
      "s1",
      "s2",
      "s3",
      "s4",
    ]);
    await check({ text: "SELECT 4" });
    expect(connection.sent.at(-1)).toEqual({ text: "SELECT 4", name: "s4" });
  });

  it("destroys a pooled connection after a failed DEALLOCATE", async () => {
    const connection = fakeConnection((query) => query.text.startsWith("DEALLOCATE"));
    const limits = resolvePreparedCheckLimits({ maxStatementsPerConnection: 1 });
    const check = requireCheck(createPreparedCheckExecutor(fakePool([connection]), limits, (n) => `s${String(n)}`));
    await check({ text: "SELECT 1" });
    await check({ text: "SELECT 2" });
    expect(connection.released).toEqual([false, true]);
  });

  it("rejects the check and destroys the connection on a socket error event", async () => {
    const listeners: ((error: Error) => void)[] = [];
    const connection = {
      ...fakeConnection(),
      query: () => new Promise<never>(() => undefined),
      on(_event: "error", listener: (error: Error) => void) {
        listeners.push(listener);
      },
      removeListener(_event: "error", listener: (error: Error) => void) {
        listeners.splice(listeners.indexOf(listener), 1);
      },
    };
    const released: (Error | boolean | undefined)[] = [];
    connection.release = (destroy) => {
      released.push(destroy);
    };
    const check = requireCheck(
      createPreparedCheckExecutor(fakePool([connection]), DEFAULT_PREPARED_CHECK_LIMITS, String),
    );
    const pending = check({ text: "SELECT 1" });
    await Promise.resolve();
    await Promise.resolve();
    const socket = new Error("ECONNRESET");
    for (const listener of [...listeners]) listener(socket);
    await expect(pending).rejects.toBe(socket);
    expect(released).toEqual([socket]);
    expect(listeners).toEqual([]);
  });

  it("leaves no gap without an error listener when a dying socket emits twice", async () => {
    // pg can emit the server's FATAL (57P01) and then "Connection terminated
    // unexpectedly" back to back; an EventEmitter throws on an unheard error.
    const emitter = new EventEmitter();
    const released: (Error | boolean | undefined)[] = [];
    const poolHeard: Error[] = [];
    const connection = {
      ...fakeConnection(),
      query: () => new Promise<never>(() => undefined),
      on(event: "error", listener: (error: Error) => void) {
        emitter.on(event, listener);
      },
      removeListener(event: "error", listener: (error: Error) => void) {
        emitter.removeListener(event, listener);
      },
      release(destroy?: Error | boolean) {
        released.push(destroy);
        // pg-pool re-attaches its own idle listener on release.
        emitter.on("error", (error: Error) => poolHeard.push(error));
      },
    };
    const check = requireCheck(
      createPreparedCheckExecutor(fakePool([connection]), DEFAULT_PREPARED_CHECK_LIMITS, String),
    );
    const pending = check({ text: "SELECT 1" });
    await Promise.resolve();
    await Promise.resolve();
    const fatal = new Error("terminating connection due to administrator command");
    const ended = new Error("Connection terminated unexpectedly");
    emitter.emit("error", fatal);
    emitter.emit("error", ended);
    await expect(pending).rejects.toBe(fatal);
    expect(released).toEqual([fatal]);
    expect(poolHeard).toEqual([ended]);
  });

  it("treats a direct pg.Client as one connection, not a pool", async () => {
    const connection = { ...fakeConnection(), processID: 42, connect: () => Promise.reject(new Error("connected")) };
    const check = requireCheck(
      createPreparedCheckExecutor(connection, DEFAULT_PREPARED_CHECK_LIMITS, (n) => `s${String(n)}`),
    );
    await check({ text: "SELECT 1" });
    expect(connection.sent).toEqual([{ text: "SELECT 1", name: "s0" }]);
  });

  it("destroys the connection when a check fails, as pool.query does", async () => {
    const connection = fakeConnection(() => true);
    const check = requireCheck(
      createPreparedCheckExecutor(fakePool([connection]), DEFAULT_PREPARED_CHECK_LIMITS, String),
    );
    await expect(check({ text: "SELECT 1" })).rejects.toThrow("failed: SELECT 1");
    expect(connection.released).toHaveLength(1);
    expect(connection.released[0]).toBeInstanceOf(Error);
  });
});
