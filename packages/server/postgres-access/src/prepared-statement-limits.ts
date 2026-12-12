/**
 * Per-connection bounds on the named statements `preparePostgresChecks` keeps.
 * PostgreSQL holds every named statement and its cached plans in the backend
 * process of the connection that prepared it, so each bound applies to one
 * connection; a pool of N connections holds at most N times these amounts.
 */
export type PreparedCheckLimits = {
  /** SQL text larger than this always executes unnamed. */
  readonly maxStatementBytes: number;
  /** Named statements one connection retains before evicting the least recently used. */
  readonly maxStatementsPerConnection: number;
  /** Total SQL text bytes one connection retains before evicting the least recently used. */
  readonly maxBytesPerConnection: number;
};

/**
 * Sized for single-digit-KiB check shapes. Measured on PostgreSQL 16 over the
 * enterprise test schema (2026-12): a prepared statement's cached plan
 * contexts hold a median of ~70x (up to ~220x) its SQL text after the
 * generic-plan switch, so 256 KiB of retained text is about 18 MB of backend
 * memory per connection at the median. A 16 KiB statement costs ~1 MB, and
 * every statement costs at least ~5 KB, which the count bound caps.
 */
export const DEFAULT_PREPARED_CHECK_LIMITS: PreparedCheckLimits = Object.freeze({
  maxStatementBytes: 16_384,
  maxStatementsPerConnection: 128,
  maxBytesPerConnection: 262_144,
});

export function resolvePreparedCheckLimits(overrides: Partial<PreparedCheckLimits> = {}): PreparedCheckLimits {
  const limits = { ...DEFAULT_PREPARED_CHECK_LIMITS, ...overrides };
  for (const [name, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new Error(`preparePostgresChecks ${name} must be a positive integer`);
    }
  }
  if (limits.maxStatementBytes > limits.maxBytesPerConnection) {
    throw new Error("preparePostgresChecks maxStatementBytes cannot exceed maxBytesPerConnection");
  }
  return Object.freeze(limits);
}
