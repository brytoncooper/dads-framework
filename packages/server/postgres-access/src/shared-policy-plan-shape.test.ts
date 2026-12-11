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
import { compilePostgresCheck, compilePostgresCheckMany } from "./policy/compile-postgres-policy.js";
import { compileSharedPointCheck } from "./policy/compile-shared-point-check.js";
import { modelHasUsersetTargets } from "./policy/policy-sql.js";

/**
 * Plan-shape assertions for the 0.6.6 performance audit. Answers are already
 * correct (the Lean differential suites prove that); these pin the SQL shape.
 *
 * Every `it.fails` below documents a defect that 0.6.6 still has. The lane
 * that fixes a defect flips its `it.fails` to `it`: vitest reports an
 * `it.fails` whose assertion starts passing as a failure, so a fix cannot land
 * silently. Preconditions run in ordinary `it` blocks so an `it.fails` can
 * only "pass" on the defect itself, never on a setup error.
 */
const E = ENTERPRISE;
const { model } = compileAccessPolicy(buildEnterpriseSchema(1));
const user = { type: E.user, id: "a0" };

describe("defect 1: SharedPolicyCompiler hops and relation CTEs filter resource_kind", () => {
  const compiled = compileSharedPointCheck(model, "plan", {
    subject: user,
    resource: { type: E.execution, id: "n0" },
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

  it.fails("defect 1: every arrow hop constrains tuple.resource_kind", () => {
    expect(hops.filter((hop) => !constrains(hop, "tuple.resource_kind"))).toEqual([]);
  });

  it.fails("defect 1: every subject_reachable relation CTE constrains resource_kind", () => {
    expect(relationCtes.filter((cte) => !constrains(cte.body, "resource_kind")).map((cte) => cte.body)).toEqual([]);
  });
});

describe("defect 5: subject_reachable scopes usersets and wildcards by resource_kind", () => {
  const compiled = compileSharedPointCheck(model, "plan", {
    subject: user,
    resource: { type: E.execution, id: "n0" },
    permission: "discover",
  });
  const reachable = namedCtes(inlineParams(compiled.text, compiled.values ?? []), "subject_reachable")[0]?.body ?? "";
  const usersetStep = reachable.slice(reachable.indexOf("FROM subject_reachable child_relation"));
  const wildcardBranch = groupAround(reachable, "direct_tuple.subject_is_wildcard = true") ?? "";

  it("precondition: the plan recurses through usersets and reads wildcards", () => {
    expect(usersetStep).toContain("child_relation.relation");
    expect(wildcardBranch).toContain("direct_tuple.relation");
  });

  it.fails("defect 5: the recursive userset step constrains child_relation.resource_kind", () => {
    expect(constrains(usersetStep, "child_relation.resource_kind")).toBe(true);
  });

  it.fails("defect 5: the wildcard branch constrains direct_tuple.resource_kind", () => {
    expect(constrains(wildcardBranch, "direct_tuple.resource_kind")).toBe(true);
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

  it.fails("defect 3: the inline forward check emits no WITH RECURSIVE", () => {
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

  it.fails("defect 4: a user-only batch binds no support-actor-only relation", () => {
    expect(boundStrings(batch.values ?? [])).not.toContain("support_read");
  });
});
