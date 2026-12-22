/**
 * createPostgresConnection close() ends the pool and is safe to call twice;
 * session settings become the pool's startup options, and anything but a
 * plain word is refused; every pool is bounded by timeouts unless told
 * otherwise, and guards nested checkouts outside production.
 */
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { pgTable, text } from "drizzle-orm/pg-core";
import { describe, expect, expectTypeOf, it, vi } from "vitest";

import type { DrizzleHandle } from "../drizzle.js";
import type { DrizzleHandle as RootHandle } from "../index.js";
import { createPostgresConnection, type CreatePostgresConnectionOptions } from "./create-postgres-connection.js";

describe("createPostgresConnection", () => {
  it("preserves the query type and infers a configured schema", async () => {
    const schema = { notes: pgTable("notes", { name: text().notNull() }) };
    const connection = createPostgresConnection(
      { schema, connectionString: "postgres://nobody:nope@127.0.0.1:1/void" },
      { error: vi.fn() },
    );
    expectTypeOf<DrizzleHandle>().toEqualTypeOf<NodePgDatabase<Record<string, unknown>>>();
    expectTypeOf<RootHandle>().toEqualTypeOf<DrizzleHandle>();
    expectTypeOf<DrizzleHandle<typeof schema>>().toEqualTypeOf<NodePgDatabase<typeof schema>>();
    expectTypeOf(connection.drizzle).toExtend<DrizzleHandle<typeof schema>>();
    expect(connection.drizzle.$client).toBe(connection.pool);
    await connection.close();
  });

  it("close ends the pool and a second close is a no-op", async () => {
    const postgres = createPostgresConnection(
      {
        schema: {},
        connectionString: "postgres://nobody:nope@127.0.0.1:1/void",
      },
      { error: vi.fn() },
    );
    expect(postgres.drizzle).toBeDefined();
    await expect(postgres.close()).resolves.toBeUndefined();
    await expect(postgres.close()).resolves.toBeUndefined();
    expect(postgres.pool.ended).toBe(true);
  });

  it("caps the pool at maxConnections, attributed or not, and keeps pg's 10 otherwise", async () => {
    const connectionString = "postgres://nobody:nope@127.0.0.1:1/void";
    const log = { error: vi.fn() };
    const capped = createPostgresConnection({ schema: {}, connectionString, maxConnections: 4 }, log);
    const attributed = createPostgresConnection(
      {
        schema: {},
        connectionString,
        maxConnections: 3,
        auditActorSource: () => undefined,
      },
      log,
    );
    const uncapped = createPostgresConnection({ schema: {}, connectionString }, log);

    expect(capped.pool.options.max).toBe(4);
    expect(attributed.pool.options.max).toBe(3);
    expect(uncapped.pool.options.max).toBe(10);
    await Promise.all([capped.close(), attributed.close(), uncapped.close()]);
  });

  it("sends session settings as startup options, attributed or not, and none when omitted", async () => {
    const connectionString = "postgres://nobody:nope@127.0.0.1:1/void";
    const log = { error: vi.fn() };
    const plain = createPostgresConnection(
      {
        schema: {},
        connectionString,
        sessionSettings: { "app.one": "on", "app.two": "off" },
      },
      log,
    );
    const attributed = createPostgresConnection(
      {
        schema: {},
        connectionString,
        auditActorSource: () => undefined,
        sessionSettings: { "app.one": "on" },
      },
      log,
    );
    const none = createPostgresConnection({ schema: {}, connectionString }, log);

    expect(plain.pool.options.options).toBe("-c app.one=on -c app.two=off");
    expect(attributed.pool.options.options).toBe("-c app.one=on");
    expect(none.pool.options.options).toBeUndefined();
    await Promise.all([plain.close(), attributed.close(), none.close()]);
  });

  it("refuses a session setting name or value that is not a plain word", () => {
    const connectionString = "postgres://nobody:nope@127.0.0.1:1/void";
    const log = { error: vi.fn() };
    const refusedSettings: readonly Readonly<Record<string, string>>[] = [
      { "app.one": "on -c other=on" },
      { "app one": "on" },
      { "app.one": "" },
    ];
    for (const sessionSettings of refusedSettings) {
      expect(() => createPostgresConnection({ schema: {}, connectionString, sessionSettings }, log)).toThrow(
        /not a plain word/,
      );
    }
  });

  it("bounds connecting, statements, and idle transactions unless told otherwise", async () => {
    const connection = open({});

    expect(connection.pool.options).toMatchObject({
      connectionTimeoutMillis: 10_000,
      statement_timeout: 25_000,
      idle_in_transaction_session_timeout: 60_000,
    });
    await connection.close();
  });

  it("takes each timeout from its option, attributed or not, and leaves session settings alone", async () => {
    const timeouts = {
      connectionTimeoutMillis: 1_000,
      statementTimeoutMs: 300_000,
      idleInTransactionSessionTimeoutMs: 5_000,
      sessionSettings: { "app.one": "on" },
    };
    const connections = [open(timeouts), open({ ...timeouts, auditActorSource: () => undefined })];

    for (const { pool } of connections) {
      expect(pool.options).toMatchObject({
        connectionTimeoutMillis: 1_000,
        statement_timeout: 300_000,
        idle_in_transaction_session_timeout: 5_000,
        options: "-c app.one=on",
      });
    }
    await Promise.all(connections.map(({ close }) => close()));
  });

  it("sends no timeout for zero", async () => {
    const connection = open({
      connectionTimeoutMillis: 0,
      statementTimeoutMs: 0,
      idleInTransactionSessionTimeoutMs: 0,
    });

    expect(connection.pool.options.connectionTimeoutMillis).toBe(0);
    expect(connection.pool.options).not.toHaveProperty("statement_timeout");
    expect(connection.pool.options).not.toHaveProperty("idle_in_transaction_session_timeout");
    await connection.close();
  });

  it("does not let a default beat a timeout the session settings name", async () => {
    const connection = open({ sessionSettings: { statement_timeout: "0" } });

    expect(connection.pool.options).not.toHaveProperty("statement_timeout");
    expect(connection.pool.options.options).toBe("-c statement_timeout=0");
    expect(connection.pool.options.idle_in_transaction_session_timeout).toBe(60_000);
    await connection.close();
  });

  it.each(["connectionTimeoutMillis", "statementTimeoutMs", "idleInTransactionSessionTimeoutMs"] as const)(
    "refuses a %s that is negative, fractional, or past what a timer holds",
    (name) => {
      for (const value of [-1, 1.5, Number.NaN, 2_147_483_648]) {
        expect(() => open({ [name]: value })).toThrow(name);
      }
    },
  );

  it("refuses an actor setting name Postgres would not take as a custom setting", () => {
    expect(() => open({ auditActorSource: () => undefined, auditActorSettingName: "audit_actor" })).toThrow(
      /auditActorSettingName/,
    );
  });

  it("guards nested checkouts outside production, and wherever the option says", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const development = [open({}), open({ enableNestedCheckoutGuard: false })];
    vi.stubEnv("NODE_ENV", "production");
    const production = [open({}), open({ enableNestedCheckoutGuard: true })];
    vi.unstubAllEnvs();

    const guarded = [...development, ...production].map(({ pool }) => Object.hasOwn(pool, "connect"));
    expect(guarded).toEqual([true, false, false, true]);
    await Promise.all([...development, ...production].map(({ close }) => close()));
  });
});

function open(options: Omit<CreatePostgresConnectionOptions, "schema" | "connectionString">) {
  return createPostgresConnection(
    { schema: {}, connectionString: "postgres://nobody:nope@127.0.0.1:1/void", ...options },
    { error: vi.fn() },
  );
}
