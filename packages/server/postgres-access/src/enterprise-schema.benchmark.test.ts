import type { PermissionQuery } from "@dads-framework/spicedb-access";
import { startUnmigratedTestPostgres } from "@dads-framework/postgres/testing";
import { afterAll, beforeAll, expect, it } from "vitest";

import { ENTERPRISE_BENCHMARK, enterpriseBenchmarkInsertSql } from "../test-support/enterprise-benchmark-fixture.js";
import { buildEnterpriseSchema, ENTERPRISE } from "../test-support/enterprise-schema.js";
import { PostgresAuthorization, relationshipSchemaMigration } from "./index.js";

/**
 * Production-shaped benchmark for the 0.6.6 performance audit: ~100k tuples
 * over 130 tenants, `permission_set#member` usersets, tenancy and mode
 * wildcards inside `&` and `-`, relation names shared across kinds, a
 * `parent_platform->administer` super admin, and a 48-item multi-permission
 * `checkMany`. Every timed call asserts its answer.
 *
 * Budgets are recorded but not enforced: 0.6.6 misses them. Set
 * `ENTERPRISE_BENCHMARK_ENFORCE=1` (or flip the constant) once the audit's P0
 * defects are fixed, so a regression fails the benchmark tier.
 */
const ENFORCE_ENTERPRISE_P95_BUDGETS = process.env["ENTERPRISE_BENCHMARK_ENFORCE"] === "1";
const ENTERPRISE_P95_BUDGET_MS: Readonly<Record<string, number>> = {
  "check:tenant-order-view": 10,
  "check:tenant-execution-view": 10,
  "check:super-admin-execution-discover": 15,
  "checkMany:tenant-48-mixed-permissions": 30,
  "lookupResources:tenant-order-view": 25,
  "lookupResources:set-member-order-manage": 25,
  "lookupResources:super-admin-order-manage": 250,
};
const STATEMENT_TIMEOUT_MS = 10_000;
const TRIALS = 15;
const E = ENTERPRISE;
const NAMESPACE = "enterprise_benchmark";

const disposers: (() => Promise<void>)[] = [];
let auth: PostgresAuthorization;
let tupleCount = 0;

beforeAll(async () => {
  if (process.env["VITEST_TIER"] !== "benchmark") return;
  const postgres = await startUnmigratedTestPostgres();
  disposers.push(postgres.stop);
  await postgres.pool.query(relationshipSchemaMigration.sql);
  await postgres.pool.query(enterpriseBenchmarkInsertSql(), [NAMESPACE]);
  await postgres.pool.query("ANALYZE dad_authorization_relationship");
  const counted = await postgres.pool.query<{ total: string }>(
    "SELECT count(*)::text AS total FROM dad_authorization_relationship WHERE namespace = $1",
    [NAMESPACE],
  );
  tupleCount = Number(counted.rows[0]?.total ?? "0");
  const client = await postgres.pool.connect();
  disposers.unshift(() => {
    client.release();
    return Promise.resolve();
  });
  await client.query(`SET statement_timeout = '${String(STATEMENT_TIMEOUT_MS)}ms'`);
  auth = new PostgresAuthorization({ model: buildEnterpriseSchema(1), namespace: NAMESPACE, executor: client });
}, 120_000);

afterAll(async () => {
  await Promise.all(disposers.map((stop) => stop()));
});

const tenantActor = { type: E.companyActor, id: "ca_0_0" };
const setMember = { type: E.user, id: "u_0_0" };
const superAdmin = { type: E.user, id: "super" };
const query = (subject: PermissionQuery["subject"], type: string, id: string, permission: string): PermissionQuery => ({
  subject,
  resource: { type, id },
  permission,
});

/** 12 orders and 12 executions, each asked `view` and `manage`: 48 items, 4 permission identities. */
function tenantBatch(): { readonly queries: readonly PermissionQuery[]; readonly expected: readonly boolean[] } {
  const queries: PermissionQuery[] = [];
  const expected: boolean[] = [];
  for (const [kind, prefix] of [
    [E.order, "ord_0_"],
    [E.execution, "exe_0_"],
  ] as const) {
    for (let index = 0; index < 12; index += 1) {
      // The actor is a member of facility fac_0_0 only, which every fifth item routes through.
      queries.push(query(tenantActor, kind, `${prefix}${String(index)}`, "view"));
      expected.push(index % 5 === 0);
      queries.push(query(tenantActor, kind, `${prefix}${String(index)}`, "manage"));
      expected.push(false);
    }
  }
  return { queries, expected };
}

it.runIf(process.env["VITEST_TIER"] === "benchmark")(
  "records enterprise-shaped check, checkMany, and lookupResources latency",
  async () => {
    const b = ENTERPRISE_BENCHMARK;
    const batch = tenantBatch();
    const lookup = (subject: PermissionQuery["subject"], permission: string) => ({
      subject,
      resourceType: E.order,
      permission,
    });
    const scenarios: Readonly<Record<string, () => Promise<void>>> = {
      "check:tenant-order-view": async () => {
        expect(await auth.check(query(tenantActor, E.order, "ord_0_0", "view"))).toBe(true);
      },
      "check:tenant-execution-view": async () => {
        expect(await auth.check(query(tenantActor, E.execution, "exe_0_1", "view"))).toBe(false);
      },
      "check:super-admin-execution-discover": async () => {
        expect(await auth.check(query(superAdmin, E.execution, "exe_5_3", "discover"))).toBe(true);
      },
      "checkMany:tenant-48-mixed-permissions": async () => {
        expect(await auth.checkMany(batch.queries)).toEqual(batch.expected);
      },
      "lookupResources:tenant-order-view": async () => {
        expect(await auth.lookupResources(lookup(tenantActor, "view"))).toHaveLength(b.ordersPerTenant / 5);
      },
      "lookupResources:set-member-order-manage": async () => {
        expect(await auth.lookupResources(lookup(setMember, "manage"))).toHaveLength(b.ordersPerTenant);
      },
      "lookupResources:super-admin-order-manage": async () => {
        expect(await auth.lookupResources(lookup(superAdmin, "manage"))).toHaveLength(b.tenants * b.ordersPerTenant);
      },
    };
    const results: Record<string, Measurement> = {};
    for (const [name, work] of Object.entries(scenarios)) {
      results[name] = await measured(work);
    }
    process.stdout.write(`${JSON.stringify({ enterpriseBenchmark: { tuples: tupleCount, results } })}\n`);
    expect(tupleCount).toBeGreaterThan(95_000);
    if (ENFORCE_ENTERPRISE_P95_BUDGETS) {
      for (const [name, budget] of Object.entries(ENTERPRISE_P95_BUDGET_MS)) {
        const result = results[name];
        const p95 = result !== undefined && "p95Ms" in result ? result.p95Ms : Number.POSITIVE_INFINITY;
        expect(p95, name).toBeLessThanOrEqual(budget);
      }
    }
  },
  600_000,
);

type Measurement =
  { readonly p50Ms: number; readonly p95Ms: number } | { readonly timedOut: true; readonly timeoutMs: number };

async function measured(work: () => Promise<void>): Promise<Measurement> {
  try {
    await work();
    await work();
    const times: number[] = [];
    for (let trial = 0; trial < TRIALS; trial += 1) {
      const start = performance.now();
      await work();
      times.push(performance.now() - start);
    }
    times.sort((left, right) => left - right);
    const at = (fraction: number) => times[Math.min(times.length - 1, Math.ceil(times.length * fraction) - 1)] ?? 0;
    return { p50Ms: Number(at(0.5).toFixed(2)), p95Ms: Number(at(0.95).toFixed(2)) };
  } catch (error) {
    if (error instanceof Error && /statement timeout|Query read timeout/.test(error.message)) {
      return { timedOut: true, timeoutMs: STATEMENT_TIMEOUT_MS };
    }
    throw error;
  }
}
