/**
 * A thrown value, reduced to what is safe to store and useful to group by.
 *
 * Pure, and the only place on the server that reads a stack — so the only
 * place that could leak one into somewhere it does not belong. Three
 * decisions live here:
 *
 * - **The fingerprint never uses the message.** Grouping has to survive
 *   rewording, and a message can carry a value that differs every time
 *   ("order 12345 not found"), which would make every occurrence its own
 *   group and the whole exercise pointless.
 * - **Only APPLICATION frames shape the fingerprint.** A fault's identity is
 *   where the application went wrong; the dependency and Node-internal frames
 *   underneath it are the same for a hundred different faults.
 *
 *   "Application" is defined by exclusion, deliberately: a frame is one unless
 *   it is `node_modules` or a `node:` internal. A positive in-repository test
 *   would need a root path to compare against, and the production bundle has
 *   none to give — `main.cjs` is one file and every frame in it points at the
 *   bundle. Excluding what is provably not ours is the test that behaves the
 *   same in development and in the image.
 * - **The message is carried but never becomes a column.** It goes in the log
 *   line beside the stack, keyed by request id. `request_log` gets the type
 *   and the fingerprint, because a message can quote whatever a user typed
 *   and that table is bounded only by retention.
 *
 * A cause is described too, but never reaches the fingerprint: the fault is
 * where the application went wrong, not what it was told on the way down.
 *
 * Describing never throws. A thrown value can carry a getter or a `Proxy` trap
 * that throws, and it is described while a failure is already being handled.
 */

import { causesOf } from "./cause-chain.js";
import { postgresErrorMetadata, type PostgresErrorMetadata } from "./postgres-error-metadata.js";

/** How many in-repo frames identify a fault; deeper ones are its context. */
const FINGERPRINT_FRAMES = 3;
const MAX_MESSAGE = 2_000;
const MAX_TYPE = 200;
/** The type of an error that will not say what it is. */
const UNREADABLE_TYPE = "UnreadableError";

/** One error behind the fault. Log line and report only, never a column. */
export type DescribedCause = {
  readonly type: string;
  readonly message: string;
  readonly stack: string | undefined;
  /** Present only on an error a Postgres driver raised. */
  readonly postgres?: PostgresErrorMetadata;
};

export type DescribedException = {
  /** The exception's class — `TypeError`, `DomainError`, `ZodError`. */
  readonly type: string;
  readonly message: string;
  /** Stable across occurrences of the same fault; safe to `GROUP BY`. */
  readonly fingerprint: string;
  /** The stack as it was, for the log line. Never stored in a column. */
  readonly stack: string | undefined;
  /** Present only when the fault itself is an error a Postgres driver raised. */
  readonly postgres?: PostgresErrorMetadata;
  /** What caused it, nearest first; empty when nothing did. At most four. */
  readonly causes: readonly DescribedCause[];
};

/** How one field is read: `read`'s value, or what stands in when it throws. */
type FieldReader = <T>(read: () => T, unreadable: T) => T;

const readOrStandIn: FieldReader = (read, unreadable) => {
  try {
    return read();
  } catch {
    return unreadable;
  }
};
const readOrThrow: FieldReader = (read) => read();

/** Never throws. A field that cannot be read is replaced, and the rest are kept. */
export function describeException(error: unknown): DescribedException {
  const described = describeError(error, readOrStandIn);
  return {
    ...described,
    fingerprint: fingerprintOf(described.type, described.stack),
    causes: causesOf(error).flatMap(describeCause),
  };
}

function describeError(error: unknown, readField: FieldReader): DescribedCause {
  const postgres = postgresErrorMetadata(error);
  return {
    type: readField(() => exceptionType(error), UNREADABLE_TYPE),
    message: readField(() => exceptionMessage(error), ""),
    stack: readField(() => exceptionStack(error), undefined),
    ...(postgres === undefined ? {} : { postgres }),
  };
}

/** A cause that cannot be read is left out: it must not cost the report of its fault. */
function describeCause(cause: unknown): readonly DescribedCause[] {
  try {
    return [describeError(cause, readOrThrow)];
  } catch {
    return [];
  }
}

function exceptionType(error: unknown): string {
  if (!(error instanceof Error)) return typeof error;
  const name: unknown = error.name;
  return typeof name === "string" ? clamp(name, MAX_TYPE) : UNREADABLE_TYPE;
}

function exceptionMessage(error: unknown): string {
  const message: unknown = error instanceof Error ? error.message : error;
  // Stringifying an arbitrary thrown object is how a payload ends up in a log
  // line. A non-Error carries no message worth guessing at.
  return typeof message === "string" ? clamp(message, MAX_MESSAGE) : "";
}

function exceptionStack(error: unknown): string | undefined {
  const stack: unknown = error instanceof Error ? error.stack : undefined;
  return typeof stack === "string" ? stack : undefined;
}

/**
 * Application frames, in order.
 *
 * A frame counts unless it is provably not ours — a dependency or a Node
 * internal. Those are the machinery a fault passed through rather than the
 * place it came from, and they are identical across unrelated faults.
 */
function applicationFrames(stack: string | undefined): readonly string[] {
  if (stack === undefined) return [];
  const frames: string[] = [];
  for (const line of stack.split("\n").slice(1)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("at ")) continue;
    if (trimmed.includes("node_modules") || trimmed.includes("node:")) continue;
    frames.push(withoutColumn(trimmed));
    if (frames.length >= FINGERPRINT_FRAMES) break;
  }
  return frames;
}

/**
 * The frame without its column number.
 *
 * A column moves when a line is reformatted and the fault has not changed;
 * keeping it would split one group into two after a prettier run.
 */
function withoutColumn(frame: string): string {
  return frame.replace(/:(\d+):(\d+)\)?$/, ":$1");
}

/**
 * A stable group key. A small non-cryptographic hash: it identifies a group
 * and guards nothing, and it must be identical for the same fault across
 * processes, which rules out anything seeded per run.
 */
function fingerprintOf(type: string, stack: string | undefined): string {
  const signature = [type, ...applicationFrames(stack)].join("|");
  let hash = 2_166_136_261;
  for (let at = 0; at < signature.length; at += 1) {
    hash ^= signature.charCodeAt(at);
    hash = Math.imul(hash, 16_777_619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function clamp(value: string, maximum: number): string {
  return value.length > maximum ? value.slice(0, maximum) : value;
}
