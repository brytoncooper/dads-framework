import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseAuditActor, systemActor } from "@dads-framework/core/audit-actor";
import { startTestPostgres, type TestPostgres } from "../testing/start-test-postgres.js";
import { createPostgresConnection } from "./create-postgres-connection.js";
import { createPostgresLockPool } from "./lock-pool.js";

/**
 * What: a pool built with session settings starts every connection with
 * them, from its first statement and after a transaction resets local
 * settings; a pool built without them never has them.
 *
 * Why against a real server: the setting travels as a Postgres startup
 * option, and only a real server shows it took (a site's database tells
 * itself from the cloud's by one).
 */
describe("createPostgresConnection session settings (integration)", () => {
  let postgres: TestPostgres;

  beforeAll(async () => {
    postgres = await startTestPostgres();
  }, 180_000);

  afterAll(async () => {
    await postgres.stop();
  });

  const SETTING = "kit_test.session_setting";

  async function settingOn(
    connection: ReturnType<typeof createPostgresConnection>,
  ): Promise<string | null | undefined> {
    const result = await connection.pool.query<{ value: string | null }>("select current_setting($1, true) as value", [
      SETTING,
    ]);
    return result.rows[0]?.value;
  }

  it("starts every connection with the settings, and a pool without them has none", async () => {
    const withSetting = createPostgresConnection(
      {
        schema: {},
        connectionString: postgres.connectionString,
        sessionSettings: { [SETTING]: "on" },
      },
      { error: () => undefined },
    );
    const without = createPostgresConnection(
      { schema: {}, connectionString: postgres.connectionString },
      { error: () => undefined },
    );
    try {
      expect(await settingOn(withSetting)).toBe("on");
      const client = await withSetting.pool.connect();
      try {
        await client.query("begin");
        await client.query("select set_config($1, 'off', true)", [SETTING]);
        await client.query("commit");
      } finally {
        client.release();
      }
      expect(await settingOn(withSetting)).toBe("on");
      expect(await settingOn(without)).not.toBe("on");
    } finally {
      await Promise.all([withSetting.close(), without.close()]);
    }
  });

  it("bounds a query session but never a lock session", async () => {
    const options = { connectionString: postgres.connectionString };
    const query = createPostgresConnection({ ...options, schema: {} }, { error: () => undefined });
    const lock = createPostgresLockPool(options, { error: () => undefined });
    const timeouts = `select current_setting('statement_timeout') as statement,
                             current_setting('idle_in_transaction_session_timeout') as idle`;
    try {
      expect((await query.pool.query(timeouts)).rows).toEqual([{ statement: "25s", idle: "1min" }]);
      expect((await lock.pool.query(timeouts)).rows).toEqual([{ statement: "0", idle: "0" }]);
    } finally {
      await Promise.all([query.close(), lock.close()]);
    }
  });

  it("writes the actor to the setting the application names", async () => {
    const connection = createPostgresConnection(
      {
        schema: {},
        connectionString: postgres.connectionString,
        auditActorSource: () => systemActor("test", "test"),
        auditActorSettingName: "acme.audit_actor",
      },
      { error: () => undefined },
    );
    try {
      const stamped = await connection.pool.query<{ actor: string }>(
        "select current_setting('acme.audit_actor') as actor",
      );
      expect(parseAuditActor(stamped.rows[0]?.actor ?? "")).toEqual(systemActor("test", "test"));
    } finally {
      await connection.close();
    }
  });
});
