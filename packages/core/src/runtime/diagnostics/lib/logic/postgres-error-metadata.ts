/**
 * What Postgres says about a failed statement that is safe to report: which
 * condition, and which constraint. Both name the schema, never a row.
 *
 * `detail` is deliberately not read. It quotes the offending values
 * (`Key (email)=(…) already exists.`), and so do `where` and `internalQuery`.
 */
export type PostgresErrorMetadata = {
  /** The five-character SQLSTATE, such as `23505` for a unique violation. */
  readonly code: string;
  readonly constraint?: string;
};

/** Every SQLSTATE Postgres defines holds a digit, which `EPIPE` and its kin do not. */
const SQLSTATE = /^(?=.*\d)[0-9A-Z]{5}$/;
const MAX_CONSTRAINT = 200;

/**
 * Reads the metadata off a driver's error, or `undefined` when it is not one.
 * The SQLSTATE is what identifies it: `code` alone is also how Node and
 * application errors spell their own identifiers.
 */
export function postgresErrorMetadata(error: unknown): PostgresErrorMetadata | undefined {
  try {
    if (!(error instanceof Error)) return undefined;
    const code = "code" in error ? error.code : undefined;
    if (typeof code !== "string" || !SQLSTATE.test(code)) return undefined;
    const constraint = "constraint" in error ? error.constraint : undefined;
    return typeof constraint === "string" && constraint !== ""
      ? { code, constraint: constraint.slice(0, MAX_CONSTRAINT) }
      : { code };
  } catch {
    return undefined;
  }
}
