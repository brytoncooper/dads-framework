import type { PermissionQuery } from "@dads-framework/spicedb-access";
import { startUnmigratedTestPostgres } from "@dads-framework/postgres/testing";
import { afterAll, beforeAll, expect, it } from "vitest";

import { ENTERPRISE_BENCHMARK, enterpriseBenchmarkInsertSql } from "../test-support/enterprise-benchmark-fixture.js";
import {
  ENTERPRISE_BENCHMARK_SUBJECTS,
  enterpriseQuery,
  enterpriseTenantBatch,
} from "../test-support/enterprise-benchmark-scenarios.js";
import { buildEnterpriseSchema, ENTERPRISE } from "../test-support/enterprise-schema.js";
import { PostgresAuthorization, relationshipSchemaMigration } from "./index.js";

/**
 * Production-shaped benchmark for the 0.6.6 performance audit: ~100k tuples
 * over 130 tenants, `permission_set#member` usersets, tenancy and mode
 * wildcards inside `&` and `-`, relation names shared across kinds, a
 * `parent_platform->administer` super admin, and a 48-item multi-permission
 * `checkMany`. Every timed call asserts its answer.
 *
 * `npm run benchmark:enterprise` sets `ENTERPRISE_BENCHMARK_ENFORCE=1`, so a
 * p95 over budget fails the benchmark tier.
 */
const ENFORCE_ENTERPRISE_P95_BUDGETS = process.env["ENTERPRISE_BENCHMARK_ENFORCE"] === "1";
const ENTERPRISE_P95_BUDGET_MS: Readonly<Record<string, number>> = {
  "check:tenant-order-view": 10,
  "check:tenant-execution-view": 10,
  // Planning-bound: an unprepared ~82 KB resource-first plan spends ~5 ms of its
  // ~8 ms p50 in planning, so single slow samples reach 10.6 ms.
  "check:super-admin-execution-discover": 15,
  "checkMany:tenant-48-mixed-permissions": 15,
  "lookupResources:tenant-order-view": 15,
  "lookupResources:set-member-order-manage": 15,
};
/**
 * The super admin reaches all 10,400 orders, so its lookup is bounded by
 * returning them. `floor:return-every-order-id` times one sorted index read of
 * those ids on the same connection with no policy: on the Docker Postgres it
 * measured p95 11.2–11.7 ms while the lookup measured 13.6–15.7 ms. The lookup
 * is budgeted at that run's floor plus this slack.
 */
const SUPER_ADMIN_LOOKUP_SLACK_OVER_FLOOR_MS = 5;
const STATEMENT_TIMEOUT_MS = 10_000;
// 40 samples so p95 excludes the two slowest; at 15 it was the single slowest sample.
const TRIALS = 40;
const E = ENTERPRISE;
const NAMESPACE = "enterprise_benchmark";

const disposers: (() => Promise<void>)[] = [];
let auth: PostgresAuthorization;
let transferFloor: () => Promise<void>;
let tupleCount = 0;

beforeAll(async () => {
  if (process.env["VITEST_TIER"] !== "benchmark") return;
  const postgres = await startUnmigratedTestPostgres();
  disposers.push(postgres.stop);
  await postgres.pool.query(relationshipSchemaMigration.sql);
  await postgres.pool.query(enterpriseBenchmarkInsertSql(), [NAMESPACE]);
  // VACUUM as well: the bulk insert would otherwise trigger autovacuum mid-run,
  // and index-only scans fetch heap pages until the visibility map is set.
  await postgres.pool.query("VACUUM ANALYZE dad_authorization_relationship");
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
  // The floor for returning every order id: one sorted index read and the transfer, no policy.
  transferFloor = async () => {
    const ids = await client.query({
      text: "SELECT resource_id FROM dad_authorization_relationship WHERE namespace = $1 AND resource_kind = $2 AND relation = 'parent_platform' ORDER BY resource_id",
      values: [NAMESPACE, E.order],
    });
    expect(ids.rows).toHaveLength(ENTERPRISE_BENCHMARK.tenants * ENTERPRISE_BENCHMARK.ordersPerTenant);
  };
  auth = new PostgresAuthorization({ model: buildEnterpriseSchema(1), namespace: NAMESPACE, executor: client });
}, 120_000);

afterAll(async () => {
  await Promise.all(disposers.map((stop) => stop()));
});

const { tenantActor, setMember, superAdmin } = ENTERPRISE_BENCHMARK_SUBJECTS;
const query = enterpriseQuery;
const tenantBatch = enterpriseTenantBatch;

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
    results["floor:return-every-order-id"] = await measured(transferFloor);
    process.stdout.write(`${JSON.stringify({ enterpriseBenchmark: { tuples: tupleCount, results } })}\n`);
    expect(tupleCount).toBeGreaterThan(95_000);
    if (ENFORCE_ENTERPRISE_P95_BUDGETS) {
      const p95 = (name: string): number => {
        const result = results[name];
        return result !== undefined && "p95Ms" in result ? result.p95Ms : Number.POSITIVE_INFINITY;
      };
      for (const [name, budget] of Object.entries(ENTERPRISE_P95_BUDGET_MS)) {
        expect(p95(name), name).toBeLessThanOrEqual(budget);
      }
      const superAdminLookup = "lookupResources:super-admin-order-manage";
      expect(p95(superAdminLookup), superAdminLookup).toBeLessThanOrEqual(
        p95("floor:return-every-order-id") + SUPER_ADMIN_LOOKUP_SLACK_OVER_FLOOR_MS,
      );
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
