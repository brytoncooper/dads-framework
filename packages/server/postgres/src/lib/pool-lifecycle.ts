import type { Pool } from "pg";

import { listenForCheckedOutClientErrors } from "./checked-out-client-errors.js";

export type PostgresPoolErrorLog = {
  error(obj: object, msg?: string): void;
};

/**
 * Logs every client error of `pool`. An unlistened `error` event kills the
 * process. pg emits an idle client's error on the pool and a checked-out
 * client's on the client itself, so both are listened for.
 */
export function logPoolErrors(pool: Pool, log: PostgresPoolErrorLog): void {
  pool.on("error", (error) => {
    log.error({ event: "database.idle-client-error", err: error }, "idle postgres client errored (connection dropped)");
  });
  listenForCheckedOutClientErrors(pool, (error) => {
    log.error(
      { event: "database.checked-out-client-error", err: error },
      "checked-out postgres client errored (connection dropped)",
    );
  });
}

/** Ends `pool` once, so teardown paths can never trip "end called twice". */
export function closeOnce(pool: Pool): () => Promise<void> {
  let ended = false;
  return () => {
    if (ended) return Promise.resolve();
    ended = true;
    return pool.end();
  };
}
