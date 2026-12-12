import { startUnmigratedTestPostgres } from "@dads-framework/postgres/testing";
import type { PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { enterpriseBenchmarkInsertSql } from "../test-support/enterprise-benchmark-fixture.js";
import {
  ENTERPRISE_BENCHMARK_SUBJECTS,
  ENTERPRISE_ORDER_SCOPE_COLUMNS,
  ENTERPRISE_ORDERS_INSERT_SQL,
  ENTERPRISE_ORDERS_TABLE_DDL,
  enterpriseQuery,
  enterpriseTenantBatch,
} from "../test-support/enterprise-benchmark-scenarios.js";
import { buildEnterpriseSchema, ENTERPRISE } from "../test-support/enterprise-schema.js";
import { PostgresAuthorization, relationshipSchemaMigration } from "./index.js";
import type { PostgresAccessExecutor } from "./postgres-options.js";
import type { PostgresQuery } from "./postgres-types.js";

/**
 * PostgreSQL JIT-compiles any statement whose estimated total cost exceeds
 * `jit_above_cost` (default 100,000), and inlines and optimizes above 500,000;
 * on a JIT-enabled server that costs seconds for an authorization statement
 * that executes in milliseconds. Estimates of per-row correlated policy SQL
 * scale with rows × policy size, so this guard EXPLAINs (without running) the
 * exact statements the adapter sends for the tenant scenarios on the analyzed
 * enterprise benchmark world and keeps every one under the JIT threshold.
 */
const JIT_ABOVE_COST = 100_000;
const NAMESPACE = "enterprise_cost";
const E = ENTERPRISE;
const { tenantActor, setMember, superAdmin } = ENTERPRISE_BENCHMARK_SUBJECTS;

const disposers: (() => Promise<void>)[] = [];
const recorded: PostgresQuery[] = [];
let client: PoolClient;
let auth: PostgresAuthorization;

beforeAll(async () => {
  const postgres = await startUnmigratedTestPostgres();
  disposers.push(postgres.stop);
  await postgres.pool.query(relationshipSchemaMigration.sql);
  await postgres.pool.query(enterpriseBenchmarkInsertSql(), [NAMESPACE]);
  await postgres.pool.query(ENTERPRISE_ORDERS_TABLE_DDL);
  await postgres.pool.query(ENTERPRISE_ORDERS_INSERT_SQL, [NAMESPACE]);
  await postgres.pool.query("ANALYZE dad_authorization_relationship");
  await postgres.pool.query("ANALYZE bench_orders");
  client = await postgres.pool.connect();
  disposers.unshift(() => {
    client.release();
    return Promise.resolve();
  });
  const executor: PostgresAccessExecutor = {
    query(query) {
      recorded.push(query);
      return client.query(query);
    },
  };
  auth = new PostgresAuthorization({ model: buildEnterpriseSchema(1), namespace: NAMESPACE, executor });
}, 180_000);

afterAll(async () => {
  await Promise.all(disposers.map((stop) => stop()));
});

/** The one statement `work` sent, after checking it answered. */
async function sentBy(work: () => Promise<void>): Promise<PostgresQuery> {
  recorded.length = 0;
  await work();
  expect(recorded).toHaveLength(1);
  const [query] = recorded;
  if (query === undefined) throw new Error("no statement recorded");
  return query;
}

async function estimatedCost(query: PostgresQuery): Promise<number> {
  const result = await client.query<{ "QUERY PLAN": unknown }>({
    text: `EXPLAIN (FORMAT JSON) ${query.text}`,
    values: [...(query.values ?? [])],
  });
  return totalCost(result.rows[0]?.["QUERY PLAN"]);
}

function totalCost(plan: unknown): number {
  const first: unknown = Array.isArray(plan) ? plan[0] : undefined;
  if (typeof first !== "object" || first === null || !("Plan" in first)) throw new Error("unexpected EXPLAIN output");
  const node: unknown = first.Plan;
  if (typeof node !== "object" || node === null || !("Total Cost" in node)) throw new Error("plan has no Total Cost");
  const cost = node["Total Cost"];
  if (typeof cost !== "number") throw new Error("Total Cost is not a number");
  return cost;
}

async function filterCost(
  subject: (typeof ENTERPRISE_BENCHMARK_SUBJECTS)[keyof typeof ENTERPRISE_BENCHMARK_SUBJECTS],
  permission: string,
  scoped: boolean,
): Promise<number> {
  const filter = auth.compileFilter({
    subject,
    resourceType: E.order,
    permission,
    idColumn: "o.id",
    ...(scoped ? { scopeColumns: ENTERPRISE_ORDER_SCOPE_COLUMNS } : {}),
  });
  return estimatedCost({ text: `SELECT o.id FROM bench_orders o WHERE ${filter.sql}`, values: [...filter.values] });
}

describe("planner cost of tenant authorization statements stays under jit_above_cost", () => {
  const costs: Record<string, number> = {};
  afterAll(() => {
    process.stdout.write(`${JSON.stringify({ enterprisePlannerCost: costs })}\n`);
  });

  const guard = (name: string, measure: () => Promise<number>): void => {
    it(name, async () => {
      const cost = await measure();
      costs[name] = cost;
      expect(cost, name).toBeLessThan(JIT_ABOVE_COST);
    });
  };

  guard("check:tenant-order-view", async () =>
    estimatedCost(
      await sentBy(async () => {
        expect(await auth.check(enterpriseQuery(tenantActor, E.order, "ord_0_0", "view"))).toBe(true);
      }),
    ),
  );
  guard("check:tenant-execution-view", async () =>
    estimatedCost(
      await sentBy(async () => {
        expect(await auth.check(enterpriseQuery(tenantActor, E.execution, "exe_0_1", "view"))).toBe(false);
      }),
    ),
  );
  guard("check:super-admin-execution-discover", async () =>
    estimatedCost(
      await sentBy(async () => {
        expect(await auth.check(enterpriseQuery(superAdmin, E.execution, "exe_5_3", "discover"))).toBe(true);
      }),
    ),
  );
  guard("checkMany:tenant-48-mixed-permissions", async () => {
    const batch = enterpriseTenantBatch();
    return estimatedCost(
      await sentBy(async () => {
        expect(await auth.checkMany(batch.queries)).toEqual(batch.expected);
      }),
    );
  });
  guard("compileFilter:tenant-order-view", () => filterCost(tenantActor, "view", false));
  guard("compileFilter:scoped:tenant-order-view", () => filterCost(tenantActor, "view", true));
  guard("compileFilter:scoped:set-member-order-manage", () => filterCost(setMember, "manage", true));
});
