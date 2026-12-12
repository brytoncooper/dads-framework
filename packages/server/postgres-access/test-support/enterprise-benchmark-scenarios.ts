import type { PermissionQuery } from "@dads-framework/spicedb-access";

import { ENTERPRISE } from "./enterprise-schema.js";

const E = ENTERPRISE;

/** The benchmark's subjects: a tenant actor, a permission-set member, and the platform super admin. */
export const ENTERPRISE_BENCHMARK_SUBJECTS = {
  tenantActor: { type: E.companyActor, id: "ca_0_0" },
  setMember: { type: E.user, id: "u_0_0" },
  superAdmin: { type: E.user, id: "super" },
} as const;

export function enterpriseQuery(
  subject: PermissionQuery["subject"],
  type: string,
  id: string,
  permission: string,
): PermissionQuery {
  return { subject, resource: { type, id }, permission };
}

/** 12 orders and 12 executions, each asked `view` and `manage`: 48 items, 4 permission identities. */
export function enterpriseTenantBatch(): {
  readonly queries: readonly PermissionQuery[];
  readonly expected: readonly boolean[];
} {
  const queries: PermissionQuery[] = [];
  const expected: boolean[] = [];
  for (const [kind, prefix] of [
    [E.order, "ord_0_"],
    [E.execution, "exe_0_"],
  ] as const) {
    for (let index = 0; index < 12; index += 1) {
      // The actor is a member of facility fac_0_0 only, which every fifth item routes through.
      queries.push(
        enterpriseQuery(ENTERPRISE_BENCHMARK_SUBJECTS.tenantActor, kind, `${prefix}${String(index)}`, "view"),
      );
      expected.push(index % 5 === 0);
      queries.push(
        enterpriseQuery(ENTERPRISE_BENCHMARK_SUBJECTS.tenantActor, kind, `${prefix}${String(index)}`, "manage"),
      );
      expected.push(false);
    }
  }
  return { queries, expected };
}

/**
 * An application `bench_orders` table built from the order tuples, one row per
 * order with its parent foreign keys, for scoped `compileFilter` lists.
 */
export const ENTERPRISE_ORDERS_TABLE_DDL =
  "CREATE TABLE bench_orders (id text PRIMARY KEY, owner_id text, party_id text, facility_id text, platform_id text)";

/** Fills `bench_orders`; bind `$1` to the namespace. */
export const ENTERPRISE_ORDERS_INSERT_SQL = `INSERT INTO bench_orders
  SELECT resource_id AS id,
    max(subject_id) FILTER (WHERE relation = 'owner') AS owner_id,
    max(subject_id) FILTER (WHERE relation = 'party') AS party_id,
    max(subject_id) FILTER (WHERE relation = 'authorized_facility') AS facility_id,
    max(subject_id) FILTER (WHERE relation = 'parent_platform') AS platform_id
  FROM dad_authorization_relationship
  WHERE namespace = $1 AND resource_kind = '${E.order}'
  GROUP BY resource_id`;

/** `scopeColumns` for `bench_orders o`. */
export const ENTERPRISE_ORDER_SCOPE_COLUMNS = {
  owner: "o.owner_id",
  party: "o.party_id",
  authorized_facility: "o.facility_id",
  parent_platform: "o.platform_id",
} as const;
