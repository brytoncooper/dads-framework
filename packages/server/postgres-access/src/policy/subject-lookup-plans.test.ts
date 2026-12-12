import { describe, expect, it } from "vitest";
import { model as parityModel } from "../../test-support/parity-world.js";
import { layeredModel } from "../../test-support/layered-world.js";
import { makeChain } from "../../test-support/benchmark-chain.js";
import { buildEnterpriseSchema } from "../../test-support/enterprise-schema.js";
import { compileAccessPolicy } from "../compile-access-policy.js";
import { compilePostgresSubjectLookup } from "./compile-subject-lookup.js";
import type { AuthorizationModelDefinition, NormalizedSubjectLookup } from "./policy-model.js";
import { SubjectLookupPlans } from "./subject-lookup-plans.js";

const policies = [
  ["parity", compileAccessPolicy(parityModel).model],
  ["layered", compileAccessPolicy(layeredModel).model],
  ["linear chain", compileAccessPolicy(makeChain(6, 1, "usersets").model).model],
  ["enterprise", compileAccessPolicy(buildEnterpriseSchema(1)).model],
] as const;

// Resource ids collide with type, permission, and placeholder text, so a
// template that confused a constant with the slot would bind a wrong value.
const resourceIds = ["doc-1", "user", "view", "$1", "'; --"] as const;

function lookups(model: AuthorizationModelDefinition, id: string): NormalizedSubjectLookup[] {
  return model.permissions.flatMap((permission) =>
    model.entities.map((entity) => ({
      resource: { type: permission.entity, id },
      permission: permission.wireName,
      subjectType: entity.wireName,
    })),
  );
}

describe.each(policies)("SubjectLookupPlans on the %s model", (_, model) => {
  it("binds every lookup identical to direct compilation from one template per shape", () => {
    const plans = new SubjectLookupPlans(model);
    for (const id of resourceIds) {
      for (const request of lookups(model, id)) {
        expect(plans.lookup("ns", request)).toEqual(compilePostgresSubjectLookup(model, "ns", request));
      }
    }
    const shapes = lookups(model, "x").length;
    expect(plans.lookups.stats).toEqual({
      derivations: shapes,
      hits: shapes * (resourceIds.length - 1),
      directCompilations: 0,
    });
  });

  it("never shares a template across namespaces or subject types", () => {
    const plans = new SubjectLookupPlans(model);
    const [first] = lookups(model, "r");
    if (first === undefined) throw new Error("Expected a permission");
    const otherSubjectType = model.entities.find((entity) => entity.wireName !== first.subjectType)?.wireName;
    if (otherSubjectType === undefined) throw new Error("Expected two entities");
    const variants: NormalizedSubjectLookup[] = [first, { ...first, subjectType: otherSubjectType }];
    for (const namespace of ["ns", "other"]) {
      for (const request of variants) {
        expect(plans.lookup(namespace, request)).toEqual(compilePostgresSubjectLookup(model, namespace, request));
      }
    }
    expect(plans.lookups.stats.derivations).toBe(4);
  });
});
