import type { HttpErrorResponse } from "@dads-framework/core/errors/map-error-to-http-response";

/**
 * The two Postgres refusals that mean "not now" rather than "broken": the
 * statement was cancelled for running too long, or a lock was not granted in
 * time. A caller can retry both, so they answer 503 with a stable code instead
 * of a masked 500. The message is ours; nothing the driver said is repeated.
 */
const UNAVAILABLE_BY_SQLSTATE: ReadonlyMap<unknown, { readonly code: string; readonly message: string }> = new Map([
  // query_canceled: `statement_timeout`, or an operator's pg_cancel_backend.
  ["57014", { code: "QUERY_TIMED_OUT", message: "The request took too long to finish. Narrow it or try again." }],
  // lock_not_available: `lock_timeout`, or a NOWAIT lock.
  ["55P03", { code: "RESOURCE_BUSY", message: "That record is busy right now. Try again in a moment." }],
]);

/** How many wrapped causes are followed, so a cyclic or pathological chain stays bounded. */
const MAX_CAUSE_DEPTH = 10;

/**
 * The 503 for a Postgres timeout or lock refusal anywhere in the error's
 * `cause` chain (a query builder wraps the driver's error in one), or null.
 * Still `unexpected`: a slow query is an incident to log and report, even
 * though the client is told it may retry.
 */
export function mapPostgresUnavailability(error: unknown, requestId: string): HttpErrorResponse | null {
  let current: unknown = error;
  for (let depth = 0; depth <= MAX_CAUSE_DEPTH; depth += 1) {
    if (typeof current !== "object" || current === null) return null;
    const refusal = UNAVAILABLE_BY_SQLSTATE.get(safeReadProperty(current, "code"));
    if (refusal !== undefined) {
      return { status: 503, body: { error: { ...refusal, requestId } }, unexpected: true };
    }
    current = safeReadProperty(current, "cause");
  }
  return null;
}

function safeReadProperty(target: object, property: string): unknown {
  try {
    return Reflect.get(target, property);
  } catch {
    return undefined;
  }
}
