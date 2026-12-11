import { ENTERPRISE } from "./enterprise-schema.js";

const E = ENTERPRISE;

/** Shape of the multi-tenant benchmark world; ids are `<prefix>_<tenant>_<n>`. */
export const ENTERPRISE_BENCHMARK = {
  tenants: 130,
  facilitiesPerTenant: 5,
  ordersPerTenant: 80,
  executionsPerTenant: 40,
  productsPerTenant: 10,
  setMembersPerTenant: 5,
  companyActorsPerTenant: 5,
} as const;

type TupleFamily = {
  readonly resourceKind: string;
  readonly resourceId: string;
  readonly relation: string;
  readonly subjectKind: string;
  /** SQL text expression, or `null` for a wildcard subject. */
  readonly subjectId: string | null;
  readonly subjectRelation?: string;
  /** `FROM` clause binding `t` (tenant) and optionally `k` (item index). */
  readonly series: string;
};

const lit = (value: string): string => `'${value.replaceAll("'", "''")}'`;

function tupleFamilies(): readonly TupleFamily[] {
  const b = ENTERPRISE_BENCHMARK;
  const tenants = `generate_series(0, ${String(b.tenants - 1)}) t`;
  const per = (count: number): string => `${tenants}, generate_series(0, ${String(count - 1)}) k`;
  const org = "'org_' || t";
  const facility = (index: string): string => `'fac_' || t || '_' || (${index})`;
  const order = "'ord_' || t || '_' || k";
  const execution = "'exe_' || t || '_' || k";
  const product = "'prod_' || t || '_' || k";
  const facilities = b.facilitiesPerTenant;
  return [
    {
      resourceKind: E.organization,
      resourceId: org,
      relation: "parent_platform",
      subjectKind: E.platform,
      subjectId: "'p0'",
      series: tenants,
    },
    {
      resourceKind: E.organization,
      resourceId: org,
      relation: "platform_tenancy",
      subjectKind: E.companyActor,
      subjectId: null,
      series: tenants,
    },
    {
      resourceKind: E.organization,
      resourceId: org,
      relation: "platform_tenancy",
      subjectKind: E.user,
      subjectId: null,
      series: tenants,
    },
    {
      resourceKind: E.organization,
      resourceId: org,
      relation: "admin",
      subjectKind: E.permissionSet,
      subjectId: "'ps_' || t",
      subjectRelation: "member",
      series: tenants,
    },
    {
      resourceKind: E.organization,
      resourceId: org,
      relation: "member",
      subjectKind: E.companyActor,
      subjectId: "'ca_' || t || '_' || k",
      series: per(b.companyActorsPerTenant),
    },
    {
      resourceKind: E.permissionSet,
      resourceId: "'ps_' || t",
      relation: "member",
      subjectKind: E.user,
      subjectId: "'u_' || t || '_' || k",
      series: per(b.setMembersPerTenant),
    },
    {
      resourceKind: E.permissionSet,
      resourceId: "'ps_' || t",
      relation: "facility",
      subjectKind: E.facility,
      subjectId: facility("0"),
      series: tenants,
    },
    {
      resourceKind: E.facility,
      resourceId: facility("k"),
      relation: "owner",
      subjectKind: E.organization,
      subjectId: org,
      series: per(facilities),
    },
    {
      resourceKind: E.facility,
      resourceId: facility("k"),
      relation: "parent_platform",
      subjectKind: E.platform,
      subjectId: "'p0'",
      series: per(facilities),
    },
    {
      resourceKind: E.facility,
      resourceId: facility("k"),
      relation: "member",
      subjectKind: E.companyActor,
      subjectId: "'ca_' || t || '_' || k",
      series: per(facilities),
    },
    {
      resourceKind: E.facility,
      resourceId: facility("k"),
      relation: "sync_read",
      subjectKind: E.edgeDevice,
      subjectId: "'dev_' || t",
      series: per(facilities),
    },
    {
      resourceKind: E.order,
      resourceId: order,
      relation: "owner",
      subjectKind: E.organization,
      subjectId: org,
      series: per(b.ordersPerTenant),
    },
    {
      resourceKind: E.order,
      resourceId: order,
      relation: "authorized_facility",
      subjectKind: E.facility,
      subjectId: facility(`k % ${String(facilities)}`),
      series: per(b.ordersPerTenant),
    },
    {
      resourceKind: E.order,
      resourceId: order,
      relation: "party",
      subjectKind: E.organization,
      subjectId: `'org_' || ((t + 1) % ${String(b.tenants)})`,
      series: per(b.ordersPerTenant),
    },
    {
      resourceKind: E.order,
      resourceId: order,
      relation: "parent_platform",
      subjectKind: E.platform,
      subjectId: "'p0'",
      series: per(b.ordersPerTenant),
    },
    {
      resourceKind: E.order,
      resourceId: order,
      relation: "mode_truck",
      subjectKind: E.companyActor,
      subjectId: null,
      series: per(b.ordersPerTenant),
    },
    {
      resourceKind: E.order,
      resourceId: order,
      relation: "mode_truck",
      subjectKind: E.user,
      subjectId: null,
      series: per(b.ordersPerTenant),
    },
    {
      resourceKind: E.execution,
      resourceId: execution,
      relation: "order",
      subjectKind: E.order,
      subjectId: "'ord_' || t || '_' || (k * 2)",
      series: per(b.executionsPerTenant),
    },
    {
      resourceKind: E.execution,
      resourceId: execution,
      relation: "facility",
      subjectKind: E.facility,
      subjectId: facility(`(k * 2) % ${String(facilities)}`),
      series: per(b.executionsPerTenant),
    },
    {
      resourceKind: E.execution,
      resourceId: execution,
      relation: "owner",
      subjectKind: E.organization,
      subjectId: org,
      series: per(b.executionsPerTenant),
    },
    {
      resourceKind: E.execution,
      resourceId: execution,
      relation: "mode_truck",
      subjectKind: E.companyActor,
      subjectId: null,
      series: per(b.executionsPerTenant),
    },
    {
      resourceKind: E.execution,
      resourceId: execution,
      relation: "mode_truck",
      subjectKind: E.user,
      subjectId: null,
      series: per(b.executionsPerTenant),
    },
    {
      resourceKind: E.execution,
      resourceId: execution,
      relation: "mode_rail",
      subjectKind: E.companyActor,
      subjectId: null,
      series: per(b.executionsPerTenant),
    },
    {
      resourceKind: E.product,
      resourceId: product,
      relation: "owner",
      subjectKind: E.organization,
      subjectId: org,
      series: per(b.productsPerTenant),
    },
    {
      resourceKind: E.product,
      resourceId: product,
      relation: "facility",
      subjectKind: E.facility,
      subjectId: facility(`k % ${String(facilities)}`),
      series: per(b.productsPerTenant),
    },
    {
      resourceKind: E.platform,
      resourceId: "'p0'",
      relation: "super_admin",
      subjectKind: E.user,
      subjectId: "'super'",
      series: "generate_series(0, 0) t",
    },
  ];
}

/**
 * One bulk `INSERT ... SELECT` for the whole multi-tenant world: every tenant
 * reuses the same relation names on many kinds, shares tenancy and mode
 * wildcards, names another tenant as order party, and sits under one platform
 * whose `super_admin` reaches everything. Bind `$1` to the namespace.
 */
export function enterpriseBenchmarkInsertSql(): string {
  const selects = tupleFamilies().map((family) => {
    const wildcard = family.subjectId === null;
    return `SELECT ${lit(family.resourceKind)}, ${family.resourceId}, ${lit(family.relation)}, ${lit(family.subjectKind)}, ${
      wildcard ? "''" : family.subjectId
    }, ${lit(family.subjectRelation ?? "")}, ${String(wildcard)} FROM ${family.series}`;
  });
  return `INSERT INTO dad_authorization_relationship
      (namespace, resource_kind, resource_id, relation, subject_kind, subject_id, subject_relation, subject_is_wildcard)
    SELECT $1, f.* FROM (${selects.join("\n UNION ALL ")}) f`;
}
