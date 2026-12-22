/**
 * The errors behind an error.
 *
 * A data layer that wraps its driver throws "the query failed" and keeps the
 * reason in `cause`, so a report without the chain says that something broke
 * and never what.
 */

/** How many causes are followed, so a pathological chain stays bounded. */
const MAX_CAUSES = 4;

/** What `error` was caused by, nearest first. Ends at a cycle or a cause that cannot be read. */
export function causesOf(error: unknown): readonly unknown[] {
  const seen = new Set<unknown>([error]);
  const causes: unknown[] = [];
  let cause = causeOf(error);
  while (cause !== undefined && cause !== null && !seen.has(cause) && causes.length < MAX_CAUSES) {
    seen.add(cause);
    causes.push(cause);
    cause = causeOf(cause);
  }
  return causes;
}

function causeOf(error: unknown): unknown {
  try {
    return error instanceof Error ? error.cause : undefined;
  } catch {
    return undefined;
  }
}
