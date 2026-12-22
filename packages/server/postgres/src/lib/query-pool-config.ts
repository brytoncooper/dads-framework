import type { PoolConfig } from "pg";

const DEFAULT_CONNECTION_TIMEOUT_MS = 10_000;
/** Under the usual 30 s request deadline, so Postgres frees the connection first. */
const DEFAULT_STATEMENT_TIMEOUT_MS = 25_000;
const DEFAULT_IDLE_IN_TRANSACTION_SESSION_TIMEOUT_MS = 60_000;

/** The largest delay a Node timer and a Postgres timeout setting both accept. */
const MAX_TIMEOUT_MS = 2_147_483_647;

/** What decides the native pg configuration of a query pool. */
export type QueryPoolOptions = {
  /** Postgres connection string from the validated environment. */
  readonly connectionString: string;
  /**
   * The most connections this pool opens at once. Omitted, pg's own default
   * (10) applies, which is what every deployed process runs. Tests that boot
   * many apps against one shared Postgres pass a smaller number so the sum
   * of their pools fits under its `max_connections`.
   */
  readonly maxConnections?: number;
  /**
   * How long a caller waits for a free or new connection before failing.
   * Defaults to 10 000 ms; `0` waits forever.
   */
  readonly connectionTimeoutMillis?: number;
  /**
   * How long one statement may run before Postgres cancels it. Defaults to
   * 25 000 ms; `0` sends no timeout, leaving the server's own setting.
   */
  readonly statementTimeoutMs?: number;
  /**
   * How long an open transaction may sit idle before Postgres closes its
   * connection, releasing its locks. Defaults to 60 000 ms; `0` sends no
   * timeout, leaving the server's own setting.
   */
  readonly idleInTransactionSessionTimeoutMs?: number;
  /**
   * Settings every connection of this pool starts with, sent as Postgres
   * startup options (`-c name=value`), so they hold from a connection's first
   * statement and no checkout can miss them. Omitted, connections start with
   * none. Names and values are plain words (letters, digits, `_`, `.`); any
   * other refuses the construction, since a startup option cannot carry a
   * space unescaped. A connection string that names its own `options`
   * overrides these (pg lets the string win), so callers pass none there.
   */
  readonly sessionSettings?: Readonly<Record<string, string>>;
};

/**
 * The timeouts travel as pg's native fields rather than in `options`, so a
 * connection string that carries its own `options` does not drop them.
 */
export function queryPoolConfigOf(options: QueryPoolOptions): PoolConfig {
  const statementTimeoutMs = sessionTimeoutOf(options, "statementTimeoutMs");
  const idleTimeoutMs = sessionTimeoutOf(options, "idleInTransactionSessionTimeoutMs");
  return {
    connectionString: options.connectionString,
    connectionTimeoutMillis: checkedTimeoutMs(
      "connectionTimeoutMillis",
      options.connectionTimeoutMillis ?? DEFAULT_CONNECTION_TIMEOUT_MS,
    ),
    ...(options.maxConnections === undefined ? {} : { max: options.maxConnections }),
    ...(statementTimeoutMs === 0 ? {} : { statement_timeout: statementTimeoutMs }),
    ...(idleTimeoutMs === 0 ? {} : { idle_in_transaction_session_timeout: idleTimeoutMs }),
    ...(options.sessionSettings === undefined ? {} : { options: startupOptionsOf(options.sessionSettings) }),
  };
}

export function checkedTimeoutMs(name: string, value: number): number {
  if (!Number.isInteger(value) || value < 0 || value > MAX_TIMEOUT_MS) {
    throw new Error(
      `${name} must be a whole number of milliseconds from 0 to ${String(MAX_TIMEOUT_MS)}, got ${String(value)}.`,
    );
  }
  return value;
}

const SESSION_TIMEOUTS = {
  statementTimeoutMs: { setting: "statement_timeout", fallback: DEFAULT_STATEMENT_TIMEOUT_MS },
  idleInTransactionSessionTimeoutMs: {
    setting: "idle_in_transaction_session_timeout",
    fallback: DEFAULT_IDLE_IN_TRANSACTION_SESSION_TIMEOUT_MS,
  },
} as const;

/**
 * The caller's timeout, else the default. Postgres lets a native field beat
 * the same name in `options`, so the default stands aside when
 * `sessionSettings` already sets that timeout.
 */
function sessionTimeoutOf(options: QueryPoolOptions, name: keyof typeof SESSION_TIMEOUTS): number {
  const chosen = options[name];
  if (chosen !== undefined) return checkedTimeoutMs(name, chosen);
  const { setting, fallback } = SESSION_TIMEOUTS[name];
  const settingNames = Object.keys(options.sessionSettings ?? {});
  return settingNames.some((settingName) => settingName.toLowerCase() === setting) ? 0 : fallback;
}

const PLAIN_SETTING_WORD = /^[A-Za-z0-9_.]+$/;

/**
 * `{ "a.b": "on" }` → `-c a.b=on`: the startup options that set each
 * setting on a new connection. Refuses a name or value that is not a plain
 * word, rather than escape it.
 */
function startupOptionsOf(settings: Readonly<Record<string, string>>): string {
  return Object.entries(settings)
    .map(([name, value]) => {
      if (!PLAIN_SETTING_WORD.test(name) || !PLAIN_SETTING_WORD.test(value)) {
        throw new Error(
          `Session setting ${JSON.stringify(name)} = ${JSON.stringify(value)} is not a plain word (letters, digits, _ and . only).`,
        );
      }
      return `-c ${name}=${value}`;
    })
    .join(" ");
}
