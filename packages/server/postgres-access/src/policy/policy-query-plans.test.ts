import { describe, expect, it } from "vitest";
import { model as parityModel } from "../../test-support/parity-world.js";
import { layeredModel } from "../../test-support/layered-world.js";
import { makeChain } from "../../test-support/benchmark-chain.js";
import { subjectPruningModel } from "../../test-support/subject-pruning-model.js";
import { compileAccessPolicy } from "../compile-access-policy.js";
import { compileLinearCheck } from "./compile-linear-check.js";
import { compilePostgresFilter, validatePostgresFilterQuery } from "./compile-filter.js";
import { compilePostgresCheck, compilePostgresCheckMany, compilePostgresLookup } from "./compile-postgres-policy.js";
import type { AuthorizationModelDefinition, NormalizedPermissionCheck } from "./policy-model.js";
import { PolicyQueryPlans } from "./policy-query-plans.js";
import { buildPostgresResolveFilterPlan } from "./resolve-filter.js";

const policies = [
  ["parity", compileAccessPolicy(parityModel).model],
  ["layered", compileAccessPolicy(layeredModel).model],
  ["linear chain", compileAccessPolicy(makeChain(6, 1, "usersets").model).model],
] as const;

// Ids collide with type, relation, and placeholder text, and with each other,
// so a template that confused a constant with a slot would bind wrong values.
const idPairs = [
  ["alice", "doc-1"],
  ["same", "same"],
  ["user", "view"],
  ["$1", "'; --"],
] as const;

function identities(model: AuthorizationModelDefinition) {
  return model.permissions.map((permission) => ({ entity: permission.entity, permission: permission.wireName }));
}

function subjectTypes(model: AuthorizationModelDefinition): readonly string[] {
  return model.entities.map((entity) => entity.wireName);
}

describe.each(policies)("PolicyQueryPlans on the %s model", (_, model) => {
  it("binds checks, linear checks, and lookups identical to direct compilation", () => {
    const plans = new PolicyQueryPlans(model);
    for (const { entity, permission } of identities(model)) {
      for (const subjectType of subjectTypes(model)) {
        for (const [subjectId, resourceId] of idPairs) {
          const check: NormalizedPermissionCheck = {
            subject: { type: subjectType, id: subjectId },
            resource: { type: entity, id: resourceId },
            permission,
          };
          expect(plans.check("ns", check)).toEqual(compilePostgresCheck(model, "ns", check));
          expect(plans.linearCheck("ns", check)).toEqual(compileLinearCheck(model, "ns", check));
          const lookup = { subject: check.subject, resourceType: entity, permission };
          expect(plans.lookup("ns", lookup)).toEqual(compilePostgresLookup(model, "ns", lookup));
        }
      }
    }
    if (model === policies[1][1]) {
      const deepest = { type: "layered/l6", id: "r" };
      const shared = plans.check("ns", { subject: { type: "user", id: "u" }, resource: deepest, permission: "view" });
      expect(shared.text).toContain("point_policy_");
    }
    const shapes = identities(model).length * subjectTypes(model).length;
    expect(plans.checks.stats.derivations).toBe(shapes);
    expect(plans.checks.stats.directCompilations).toBe(0);
    expect(plans.lookups.stats.derivations).toBe(shapes);
  });

  it("never shares templates across namespaces, subject types, or permissions", () => {
    const plans = new PolicyQueryPlans(model);
    const [first, second] = identities(model);
    if (first === undefined || second === undefined) throw new Error("Missing identities");
    const base: NormalizedPermissionCheck = {
      subject: { type: "user", id: "u" },
      resource: { type: first.entity, id: "r" },
      permission: first.permission,
    };
    const variants: readonly NormalizedPermissionCheck[] = [
      base,
      { ...base, subject: { type: first.entity, id: "u" } },
      { ...base, resource: { type: second.entity, id: "r" }, permission: second.permission },
    ];
    for (const variant of variants) {
      for (const namespace of ["one", "two"]) {
        expect(plans.check(namespace, variant)).toEqual(compilePostgresCheck(model, namespace, variant));
      }
    }
    expect(plans.checks.stats.derivations).toBe(variants.length * 2);
    expect(plans.checks.stats.hits).toBe(0);
  });

  it("binds batches per ordered identity list and any batch size", () => {
    const plans = new PolicyQueryPlans(model);
    const all = identities(model);
    const batches = [all.slice(0, 1), all.slice(0, 3), [...all.slice(0, 3)].reverse(), all];
    for (const batch of batches) {
      for (const size of [1, 2, 5]) {
        const requests = Array.from({ length: size }, (_, index) =>
          batch.map(({ entity, permission }) => ({
            subject: { type: "user", id: `u${String(index)}` },
            resource: { type: entity, id: `${entity}-${String(index)}` },
            permission,
          })),
        ).flat();
        expect(plans.checkMany("ns", requests)).toEqual(compilePostgresCheckMany(model, "ns", requests));
      }
    }
    expect(plans.batches.stats).toEqual({
      derivations: batches.length,
      hits: batches.length * 2,
      directCompilations: 0,
    });
  });

  it("binds filters and resolve plans per idColumn, paramOffset, and scopeColumns", () => {
    const plans = new PolicyQueryPlans(model);
    const optionSets = [
      { idColumn: "d.id" },
      { idColumn: "id" },
      { idColumn: "d.id", paramOffset: 4 },
      { idColumn: "d.id", scopeColumns: "auto" as const },
      { idColumn: "d.id", scopeColumns: { a: "d.a_id" } },
    ];
    let shapes = 0;
    for (const { entity, permission } of identities(model)) {
      for (const options of optionSets) {
        shapes += 1;
        for (const [subjectId] of idPairs) {
          const subject = { type: "user", id: subjectId };
          const validated = validatePostgresFilterQuery({ ...options, subject, resourceType: entity }, model);
          const request = { subject, resourceType: entity, permission };
          expect(plans.filter("ns", request, validated)).toEqual(
            compilePostgresFilter(model, "ns", request, validated),
          );
          expect(plans.resolvePlan("ns", request, validated)).toEqual(
            buildPostgresResolveFilterPlan(model, "ns", request, validated),
          );
        }
      }
    }
    expect(plans.filters.stats.derivations).toBeLessThanOrEqual(shapes);
    expect(plans.filters.stats.directCompilations).toBe(0);
    expect(plans.resolvePlans.stats.directCompilations).toBe(0);
  });
});

describe("PolicyQueryPlans coverage", () => {
  it("exercises defined linear checks and resolve plans, not only absent ones", () => {
    let linear = 0;
    let resolved = 0;
    for (const [, model] of policies) {
      const plans = new PolicyQueryPlans(model);
      for (const { entity, permission } of identities(model)) {
        const subject = { type: "user", id: "u" };
        const check = { subject, resource: { type: entity, id: "r" }, permission };
        if (plans.linearCheck("ns", check) !== undefined) linear += 1;
        for (const scopeColumns of [{ a: "d.a_id" }, { parent: "d.parent_id" }]) {
          const validated = validatePostgresFilterQuery(
            { subject, resourceType: entity, idColumn: "d.id", scopeColumns },
            model,
          );
          const request = { subject, resourceType: entity, permission };
          if (plans.resolvePlan("ns", request, validated) !== undefined) resolved += 1;
        }
      }
      expect(plans.linearChecks.stats.directCompilations).toBe(0);
    }
    expect(linear).toBeGreaterThan(0);
    expect(resolved).toBeGreaterThan(0);
  });
});

describe("PolicyQueryPlans batch subject types", () => {
  it("never reuses a batch template across different subject-type sets for the same identities", () => {
    const plans = new PolicyQueryPlans(subjectPruningModel);
    const batchesBySubjectTypes = [["user"], ["device"], ["user", "device"], ["device", "user"]] as const;
    let differing = 0;
    for (const { entity, permission } of identities(subjectPruningModel)) {
      const texts = new Set<string>();
      for (const types of batchesBySubjectTypes) {
        const requests: NormalizedPermissionCheck[] = types.map((type, index) => ({
          subject: { type, id: `${type}-${String(index)}` },
          resource: { type: entity, id: `${entity}-${String(index)}` },
          permission,
        }));
        const direct = compilePostgresCheckMany(subjectPruningModel, "ns", requests);
        expect(plans.checkMany("ns", requests)).toEqual(direct);
        texts.add(direct.text);
      }
      if (texts.size > 1) differing += 1;
    }
    // The model must make subject-type pruning change the SQL, or this test proves nothing.
    expect(differing).toBeGreaterThan(0);
    expect(plans.batches.stats.directCompilations).toBe(0);
  });
});
