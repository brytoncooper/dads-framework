import { execFileSync } from "node:child_process";
import path from "node:path";
import type { Pool } from "pg";

import type { AuthorizationModelDefinition } from "../src/policy/policy-model.js";

/** The verified reference evaluator built by `lake build` in `formal/access-proofs`. */
export const LEAN_ORACLE_BIN = path.resolve(
  import.meta.dirname,
  "../../../../formal/access-proofs/.lake/build/bin/dads-access-oracle",
);

export type OracleCheck = {
  readonly subjectKind: string;
  readonly subjectId: string;
  readonly resourceKind: string;
  readonly resourceId: string;
  readonly permission: string;
};

export type OracleLookup = {
  readonly subjectKind: string;
  readonly subjectId: string;
  readonly resourceKind: string;
  readonly permission: string;
  readonly universe: readonly string[];
};

export type OracleAnswers = {
  readonly checks: readonly boolean[];
  readonly lookups: readonly (readonly string[])[];
};

type StoredTupleRow = {
  readonly resource_kind: string;
  readonly resource_id: string;
  readonly relation: string;
  readonly subject_kind: string;
  readonly subject_id: string;
  readonly subject_relation: string;
  readonly subject_is_wildcard: boolean;
  readonly expires_at_ms: string | null;
};

/**
 * Asks the Lean oracle about the exact post-upsert table state of `namespace`
 * at the database's own `now()`, so expiry boundaries agree with PostgreSQL.
 */
export async function askLeanOracle(
  pool: Pool,
  namespace: string,
  model: AuthorizationModelDefinition,
  checks: readonly OracleCheck[],
  lookups: readonly OracleLookup[],
): Promise<OracleAnswers> {
  const stored = await pool.query<StoredTupleRow>(
    `SELECT resource_kind, resource_id, relation, subject_kind, subject_id, subject_relation, subject_is_wildcard,
            CASE WHEN expires_at IS NULL THEN NULL
                 ELSE FLOOR(EXTRACT(EPOCH FROM expires_at) * 1000)::bigint::text END AS expires_at_ms
     FROM dad_authorization_relationship WHERE namespace = $1`,
    [namespace],
  );
  const clock = await pool.query<{ now_ms: string }>(
    "SELECT FLOOR(EXTRACT(EPOCH FROM now()) * 1000)::bigint::text AS now_ms",
  );
  return callLeanOracle({
    model: { relations: model.relations, permissions: model.permissions },
    tuples: stored.rows.map((row) => ({
      resourceKind: row.resource_kind,
      resourceId: row.resource_id,
      relation: row.relation,
      subjectKind: row.subject_kind,
      subjectId: row.subject_id,
      subjectRelation: row.subject_relation,
      subjectIsWildcard: row.subject_is_wildcard,
      expiresAt: row.expires_at_ms === null ? null : Number(row.expires_at_ms),
    })),
    now: Number(clock.rows[0]?.now_ms ?? String(Date.now())),
    checks,
    lookups,
  });
}

function callLeanOracle(payload: unknown): OracleAnswers {
  const stdout = execFileSync(LEAN_ORACLE_BIN, {
    input: JSON.stringify(payload),
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const parsed: unknown = JSON.parse(stdout);
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("checks" in parsed) ||
    !("lookups" in parsed) ||
    !Array.isArray(parsed.checks) ||
    !Array.isArray(parsed.lookups)
  ) {
    throw new Error("Unexpected Lean 4 oracle output shape");
  }
  return {
    checks: parsed.checks.map((entry) => entry === true),
    lookups: parsed.lookups.map((list) => (Array.isArray(list) ? list.map(String) : [])),
  };
}
