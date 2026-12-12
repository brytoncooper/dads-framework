import type { PermissionQuery } from "@dads-framework/spicedb-access";
import { startUnmigratedTestPostgres } from "@dads-framework/postgres/testing";
import type { Pool } from "pg";
import { leanOracleAvailable } from "../test-support/lean-oracle-availability.js";
import { expect, it } from "vitest";

import { DifferentialLedger } from "../test-support/differential-ledger.js";
import {
  buildEnterpriseSchema,
  ENTERPRISE,
  ENTERPRISE_PERMISSIONS,
  ENTERPRISE_SUBJECT_KINDS,
} from "../test-support/enterprise-schema.js";
import { insertOffSchemaUsersets } from "../test-support/enterprise-off-schema.js";
import { buildEnterpriseWorld, type EnterpriseWorld } from "../test-support/enterprise-world.js";
import { askLeanOracle, LEAN_ORACLE_BIN, type OracleLookup } from "../test-support/lean-oracle.js";
import { compileAccessPolicy } from "./compile-access-policy.js";
import { PostgresAuthorization, preparePostgresChecks, relationshipSchemaMigration } from "./index.js";
import {
  compilePostgresCheck,
  compilePostgresCheckMany,
  compilePostgresLookup,
} from "./policy/compile-postgres-policy.js";
import {
  compileSharedFilter,
  compileSharedLookup,
  compileSharedPointCheck,
} from "./policy/compile-shared-point-check.js";
import type { AuthorizationModelDefinition } from "./policy/policy-model.js";
import { readDecisionFlag } from "./postgres-response.js";

/**
 * Differential proof on a production-shaped schema (see
 * `test-support/enterprise-schema.ts`): every adapter path — dispatched and
 * forced-shared `check`, mixed and homogeneous `checkMany`, `lookupResources`,
 * `compileFilter` with and without `scopeColumns`, and `resolveFilter` — must
 * agree with the Lean oracle. This is the safety net for performance rewrites
 * of the shared-policy compiler. `LEAN_ENTERPRISE_FUZZ_SCHEMAS` sets the seed count.
 */
const SEEDS = Number(process.env["LEAN_ENTERPRISE_FUZZ_SCHEMAS"] ?? "6");
const E = ENTERPRISE;
const APP_TABLES: Readonly<Record<string, { readonly from: string; readonly scopeColumns: Record<string, string> }>> = {
  [E.order]: {
    from: "fuzz_orders row",
    scopeColumns: { owner: "row.owner_id", authorized_facility: "row.facility_id" },
  },
  [E.execution]: {
    from: "fuzz_executions row",
    scopeColumns: { order: "row.order_id", facility: "row.facility_id", owner: "row.owner_id" },
  },
};

type SeedRun = {
  readonly seed: number;
  readonly pool: Pool;
  readonly namespace: string;
  readonly model: AuthorizationModelDefinition;
  readonly auth: PostgresAuthorization;
  readonly ledger: DifferentialLedger;
};

it.runIf(leanOracleAvailable(LEAN_ORACLE_BIN))(
  "matches the Lean 4 oracle on production-shaped schemas across every check, batch, lookup, and filter path",
  async () => {
    const postgres = await startUnmigratedTestPostgres({ attributed: false });
    const ledger = new DifferentialLedger();
    try {
      const pool = postgres.pool;
      await pool.query(relationshipSchemaMigration.sql);
      await pool.query(`
        CREATE TABLE fuzz_orders (id text PRIMARY KEY, owner_id text NOT NULL, facility_id text NOT NULL);
        CREATE TABLE fuzz_executions (id text PRIMARY KEY, order_id text NOT NULL, facility_id text NOT NULL, owner_id text NOT NULL);
      `);
      for (let seed = 1; seed <= SEEDS; seed += 1) {
        await runSeed(pool, seed, ledger);
      }
    } catch (error) {
      // A timed-out query can leave its backend busy past teardown's
      // terminate wait; report that without hiding the failure that caused it.
      await postgres.stop().catch((stopError: unknown) => {
        process.stderr.write(`enterprise Lean differential teardown also failed: ${String(stopError)}\n`);
      });
      throw error;
    }
    await postgres.stop();
    process.stdout.write(`${JSON.stringify({ enterpriseLeanDifferential: { seeds: SEEDS, ...ledger.summary() } })}\n`);
    expect(ledger.mismatches.slice(0, 20)).toEqual([]);
    for (const path of ["check", "checkMany", "lookupResources", "compileFilter"]) {
      expect(ledger.sharedPlans.get(path) ?? 0, `${path} never compiled a shared plan`).toBeGreaterThan(0);
    }
    const required = Object.entries(ENTERPRISE_PERMISSIONS).flatMap(([kind, permissions]) =>
      permissions.filter((permission) => permission !== "compound").map((permission) => `${kind}#${permission}`),
    );
    expect(ledger.vacuous(required)).toEqual([]);
  },
  600_000,
);

async function runSeed(pool: Pool, seed: number, ledger: DifferentialLedger): Promise<void> {
  const namespace = `enterprise_${String(seed)}`;
  const accessModel = buildEnterpriseSchema(seed);
  const model = compileAccessPolicy(accessModel).model;
  const world = buildEnterpriseWorld(seed, Date.now());
  await pool.query("TRUNCATE dad_authorization_relationship, fuzz_orders, fuzz_executions");
  const auth = new PostgresAuthorization({ model: accessModel, namespace, executor: preparePostgresChecks(pool) });
  await auth.writeRelationships(world.writes);
  // Odd seeds also carry raw off-schema usersets, which must never grant.
  if (seed % 2 === 1) await insertOffSchemaUsersets(pool, namespace);
  for (const row of world.orderRows) {
    await pool.query("INSERT INTO fuzz_orders VALUES ($1, $2, $3)", [row.id, row.ownerId, row.facilityId]);
  }
  for (const row of world.executionRows) {
    await pool.query("INSERT INTO fuzz_executions VALUES ($1, $2, $3, $4)", [
      row.id,
      row.orderId,
      row.facilityId,
      row.ownerId,
    ]);
  }
  const checks = buildChecks(world);
  const lookups = buildLookups(world);
  const oracle = await askLeanOracle(
    pool,
    namespace,
    model,
    checks.map((query) => ({
      subjectKind: query.subject.type,
      subjectId: query.subject.id,
      resourceKind: query.resource.type,
      resourceId: query.resource.id,
      permission: query.permission,
    })),
    lookups,
  );
  const run: SeedRun = { seed, pool, namespace, model, auth, ledger };
  await compareChecks(run, checks, oracle.checks);
  await compareBatches(run, checks, oracle.checks);
  for (let index = 0; index < lookups.length; index += 1) {
    const lookup = lookups[index];
    if (lookup !== undefined) await compareLookup(run, lookup, [...(oracle.lookups[index] ?? [])].sort());
  }
}

function buildChecks(world: EnterpriseWorld): PermissionQuery[] {
  return world.actors.flatMap((subject) =>
    Object.entries(ENTERPRISE_PERMISSIONS).flatMap(([type, permissions]) =>
      (world.ids[type] ?? []).flatMap((id) =>
        permissions.map((permission) => ({ subject, resource: { type, id }, permission })),
      ),
    ),
  );
}

function buildLookups(world: EnterpriseWorld): OracleLookup[] {
  return world.actors.flatMap((subject) =>
    Object.entries(ENTERPRISE_PERMISSIONS).flatMap(([resourceKind, permissions]) =>
      permissions.map((permission) => ({
        subjectKind: subject.type,
        subjectId: subject.id,
        resourceKind,
        permission,
        universe: world.ids[resourceKind] ?? [],
      })),
    ),
  );
}

async function compareChecks(run: SeedRun, checks: readonly PermissionQuery[], expected: readonly boolean[]) {
  for (let index = 0; index < checks.length; index += 1) {
    const query = checks[index];
    const answer = expected[index];
    if (query === undefined || answer === undefined) throw new Error("Oracle answered a different check count");
    run.ledger.answer(`${query.resource.type}#${query.permission}`, answer);
    run.ledger.compare(run.seed, "check", query, answer, await run.auth.check(query));
    run.ledger.countShared("check", compilePostgresCheck(run.model, run.namespace, query).text, "point_policy_");
    const forced = compileSharedPointCheck(run.model, run.namespace, query);
    const rows = await run.pool.query<{ allowed: unknown }>(forced.text, [...(forced.values ?? [])]);
    run.ledger.compare(run.seed, "compileSharedPointCheck", query, answer, readDecisionFlag(rows.rows[0]));
  }
}

/** Mixed kinds, permissions, and subject types in one batch, then one batch per subject kind. */
async function compareBatches(run: SeedRun, checks: readonly PermissionQuery[], expected: readonly boolean[]) {
  const batches: { readonly name: string; readonly indexes: readonly number[] }[] = [
    { name: "checkMany:mixed", indexes: checks.map((_, index) => index) },
    ...ENTERPRISE_SUBJECT_KINDS.map((kind) => ({
      name: `checkMany:${kind}`,
      indexes: checks.flatMap((query, index) => (query.subject.type === kind ? [index] : [])),
    })),
  ];
  for (const batch of batches) {
    const queries = batch.indexes.flatMap((index) => checks[index] ?? []);
    run.ledger.countShared(
      "checkMany",
      compilePostgresCheckMany(run.model, run.namespace, queries).text,
      "linear_hits_",
    );
    const actual = await run.auth.checkMany(queries);
    batch.indexes.forEach((checkIndex, position) => {
      run.ledger.compare(run.seed, batch.name, checks[checkIndex], expected[checkIndex], actual[position]);
    });
  }
}

async function compareLookup(run: SeedRun, lookup: OracleLookup, expected: readonly string[]) {
  const request = {
    subject: { type: lookup.subjectKind, id: lookup.subjectId },
    resourceType: lookup.resourceKind,
    permission: lookup.permission,
  };
  const dispatched = [...(await run.auth.lookupResources(request))].sort();
  run.ledger.compare(run.seed, "lookupResources", lookup, expected, dispatched);
  run.ledger.countShared(
    "lookupResources",
    compilePostgresLookup(run.model, run.namespace, request).text,
    "point_policy_",
  );
  const forced = compileSharedLookup(run.model, run.namespace, request);
  const forcedRows = await run.pool.query<{ resource_id: string }>(forced.text, [...(forced.values ?? [])]);
  run.ledger.compare(
    run.seed,
    "compileSharedLookup",
    lookup,
    expected,
    forcedRows.rows.map((row) => row.resource_id).sort(),
  );
  const table = APP_TABLES[lookup.resourceKind];
  if (table === undefined) return;
  const select = async (filter: { readonly sql: string; readonly values: readonly unknown[] }) => {
    const rows = await run.pool.query<{ id: string }>(
      `SELECT row.id FROM ${table.from} WHERE ${filter.sql} ORDER BY row.id`,
      [...filter.values],
    );
    return rows.rows.map((row) => row.id);
  };
  const plain = run.auth.compileFilter({ ...request, idColumn: "row.id" });
  run.ledger.countShared("compileFilter", plain.sql, "point_policy_");
  run.ledger.compare(run.seed, "compileFilter", lookup, expected, await select(plain));
  const scoped = run.auth.compileFilter({ ...request, idColumn: "row.id", scopeColumns: table.scopeColumns });
  run.ledger.compare(run.seed, "compileFilter:scopeColumns", lookup, expected, await select(scoped));
  const resolved = await run.auth.resolveFilter({ ...request, idColumn: "row.id", scopeColumns: table.scopeColumns });
  run.ledger.compare(run.seed, "resolveFilter:scopeColumns", lookup, expected, await select(resolved));
  const forcedFilter = compileSharedFilter(run.model, run.namespace, request, { idColumn: "row.id", paramOffset: 1 });
  run.ledger.compare(run.seed, "compileSharedFilter", lookup, expected, await select(forcedFilter));
}
