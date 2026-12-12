import { describe, expect, it } from "vitest";

import { buildEnterpriseSchema, ENTERPRISE } from "../test-support/enterprise-schema.js";
import {
  boundStrings,
  constrains,
  groupAround,
  inlineParams,
  namedCtes,
  tupleHops,
} from "../test-support/sql-plan-shape.js";
import { compileAccessPolicy } from "./compile-access-policy.js";
import { compilePostgresFilter, validatePostgresFilterQuery } from "./policy/compile-filter.js";
import {
  compilePostgresCheck,
  compilePostgresCheckMany,
  compilePostgresLookup,
} from "./policy/compile-postgres-policy.js";
import { compileSharedLookup, compileSharedPointCheck } from "./policy/compile-shared-point-check.js";
import { modelHasUsersetTargets } from "./policy/policy-sql.js";

/**
 * Plan-shape assertions for the 0.6.6 performance audit. Answers are already
 * correct (the Lean differential suites prove that); these pin the SQL shape.
 *
 * Each `defect N` test pins the fix for a defect that 0.6.6 had (they were
 * `it.fails` on 0.6.6 and were flipped when the fixes landed). Preconditions run
 * in separate `it` blocks so a shape assertion can never pass on a setup error.
 */
const E = ENTERPRISE;
const { model } = compileAccessPolicy(buildEnterpriseSchema(1));
const user = { type: E.user, id: "a0" };

// Defects 1 and 5 concern the actor-first SharedPolicyCompiler, which now
// serves large lookups only; large point checks are resource-first (defect 3b).
describe("defect 1: SharedPolicyCompiler hops and relation CTEs filter resource_kind", () => {
  const compiled = compileSharedLookup(model, "plan", {
    subject: user,
    resourceType: E.execution,
    permission: "discover",
  });
  const sql = inlineParams(compiled.text, compiled.values ?? []);
  const pointCtes = namedCtes(sql, "point_policy_");
  const hops = pointCtes.flatMap((cte) => tupleHops(cte.body, "tuple"));
  const relationCtes = pointCtes.filter((cte) => /FROM\s+subject_reachable\b/.test(cte.body));

  it("precondition: the shared plan has tuple hops and subject_reachable relation CTEs", () => {
    expect(pointCtes.length).toBeGreaterThan(10);
    expect(hops.length).toBeGreaterThan(3);
    expect(relationCtes.length).toBeGreaterThan(3);
  });

  it("defect 1: every arrow hop constrains tuple.resource_kind", () => {
    expect(hops.filter((hop) => !constrains(hop, "tuple.resource_kind"))).toEqual([]);
  });

  it("defect 1: every subject_reachable relation CTE constrains resource_kind", () => {
    expect(relationCtes.filter((cte) => !constrains(cte.body, "resource_kind")).map((cte) => cte.body)).toEqual([]);
  });
});

describe("defect 5: subject_reachable scopes usersets and wildcards by resource_kind", () => {
  const compiled = compileSharedLookup(model, "plan", {
    subject: user,
    resourceType: E.execution,
    permission: "discover",
  });
  const reachable = namedCtes(inlineParams(compiled.text, compiled.values ?? []), "subject_reachable")[0]?.body ?? "";
  const usersetStep = reachable.slice(reachable.indexOf("FROM subject_reachable child_relation"));
  // Wildcards enter the closure only as a sole positive generator (defect 2), as in organization#tenant.
  const tenant = compileSharedLookup(model, "plan", {
    subject: user,
    resourceType: E.organization,
    permission: "tenant",
  });
  const tenantReachable = namedCtes(inlineParams(tenant.text, tenant.values ?? []), "subject_reachable")[0]?.body ?? "";
  const wildcardBranch = groupAround(tenantReachable, "direct_tuple.subject_is_wildcard = true") ?? "";

  it("precondition: the plan recurses through usersets and reads wildcards", () => {
    expect(usersetStep).toContain("child_relation.relation");
    expect(wildcardBranch).toContain("direct_tuple.relation");
  });

  it("defect 5: the recursive userset step constrains child_relation.resource_kind", () => {
    expect(constrains(usersetStep, "child_relation.resource_kind")).toBe(true);
  });

  it("defect 5: the wildcard branch constrains direct_tuple.resource_kind", () => {
    expect(constrains(wildcardBranch, "direct_tuple.resource_kind")).toBe(true);
  });
});

describe("defect 2: & and - never read a wildcard operand into subject_reachable", () => {
  // execution#discover intersects with mode_* wildcards and subtracts operands that reach them.
  const shared = compileSharedLookup(model, "plan", {
    subject: user,
    resourceType: E.execution,
    permission: "discover",
  });
  const sharedReachable = namedCtes(inlineParams(shared.text, shared.values ?? []), "subject_reachable")[0]?.body ?? "";
  const inline = compilePostgresLookup(model, "plan", {
    subject: { type: E.companyActor, id: "a0" },
    resourceType: E.order,
    permission: "view",
  });
  const inlineSql = inlineParams(inline.text, inline.values ?? []);
  const inlineReachable = namedCtes(inlineSql, "subject_reachable")[0]?.body ?? "";

  it("precondition: both plans decide a wildcard-reaching operand", () => {
    expect(inlineParams(shared.text, shared.values ?? [])).toContain("generated_row");
    expect(inlineSql).toContain("'platform_tenancy'");
  });

  it("defect 2: the shared lookup closure reads no wildcard", () => {
    expect(sharedReachable).not.toContain("subject_is_wildcard = true");
  });

  it("defect 2: the inline lookup closure never reads platform_tenancy", () => {
    expect(inlineReachable).not.toContain("platform_tenancy");
    expect(inlineSql).not.toMatch(/\b(?:INTERSECT|EXCEPT)\b/);
  });
});

describe("defect 3b: large point checks are seeded with the requested resource", () => {
  const compiled = compileSharedPointCheck(model, "plan", {
    subject: user,
    resource: { type: E.execution, id: "n0" },
    permission: "discover",
  });
  const sql = inlineParams(compiled.text, compiled.values ?? []);
  const needs = namedCtes(sql, "point_policy_need_");
  const hops = needs
    .flatMap((cte) => cte.body.split(/ UNION (?:ALL )?/))
    .filter((select) => /dad_authorization_relationship through_tuple_\d+/.test(select));

  it("precondition: the plan walks several arrow hops", () => {
    expect(needs.length).toBeGreaterThan(3);
    expect(hops.length).toBeGreaterThan(3);
  });

  it("defect 3b: never reads the actor-first subject closure", () => {
    expect(sql).not.toContain("subject_reachable");
  });

  it("defect 3b: the root is seeded with the one requested resource", () => {
    expect(needs[0]?.body).toContain("'n0'::text AS resource_id");
  });

  it("defect 3b: every hop is keyed by a candidate's resource id and kind", () => {
    expect(hops.filter((hop) => !/resource_id = (?:source|current_row)\.resource_id/.test(hop))).toEqual([]);
    expect(hops.filter((hop) => !/through_tuple_\d+\.resource_kind/.test(hop))).toEqual([]);
  });
});

describe("defect 8: a scoped filter never drops scopeColumns for a shared actor-first set", () => {
  // execution#discover is far past the 16 KB inline threshold.
  const request = { subject: user, resourceType: E.execution, permission: "discover" };
  const scoped = compilePostgresFilter(
    model,
    "plan",
    request,
    validatePostgresFilterQuery({ ...request, idColumn: "x.id", scopeColumns: { order: "x.order_id" } }),
  );
  const plain = compilePostgresFilter(
    model,
    "plan",
    request,
    validatePostgresFilterQuery({ ...request, idColumn: "x.id" }),
  );

  it("precondition: the unscoped filter takes the shared actor-first plan", () => {
    expect(plain.sql).toMatch(/point_policy_\d+\(resource_kind, resource_id\) AS MATERIALIZED/);
  });

  it("defect 8: the scoped filter keeps its scope column and never correlates to a candidate row", () => {
    expect(scoped.sql).toContain("(x.order_id)::text IN (");
    // Each row only probes uncorrelated sets, so planner cost never scales with rows × policy size.
    const probes = /\(x\.\w+\)::text (?:NOT )?IN \(/g;
    expect(scoped.sql.replace(probes, "")).not.toMatch(/\bx\.\w+/);
  });
});

describe("defect 3: no WITH RECURSIVE for userset-free leaves behind non-polymorphic arrows", () => {
  // order#sync_read = authorized_facility->sync + ticketed_facility->sync, and
  // facility#sync_read admits only edge devices, so no userset can satisfy it.
  const compiled = compilePostgresCheck(model, "plan", {
    subject: { type: E.edgeDevice, id: "a0" },
    resource: { type: E.order, id: "n0" },
    permission: "sync_read",
  });

  it("precondition: usersets exist elsewhere in the model and the check compiles inline", () => {
    expect(modelHasUsersetTargets(model)).toBe(true);
    expect(compiled.text).not.toContain("point_policy_");
    expect(boundStrings(compiled.values ?? [])).toContain("sync_read");
  });

  it("defect 3: the inline forward check emits no WITH RECURSIVE", () => {
    expect(compiled.text).not.toMatch(/WITH\s+RECURSIVE/i);
  });
});

describe("defect 4: checkMany for one subject type prunes other subject types' branches", () => {
  // organization#support_read admits only support actors.
  const request = (id: string) => ({
    subject: { type: E.user, id: `a${id.slice(1)}` },
    resource: { type: E.execution, id },
    permission: "discover",
  });
  const batch = compilePostgresCheckMany(model, "plan", ["n0", "n1", "n2"].map(request));
  const single = compileSharedPointCheck(model, "plan", request("n0"));

  it("precondition: the batch takes the shared branch and a single user check already prunes", () => {
    expect(batch.text).toContain("linear_hits_");
    expect(boundStrings(single.values ?? [])).not.toContain("support_read");
  });

  it("defect 4: a user-only batch binds no support-actor-only relation", () => {
    expect(boundStrings(batch.values ?? [])).not.toContain("support_read");
  });
});
