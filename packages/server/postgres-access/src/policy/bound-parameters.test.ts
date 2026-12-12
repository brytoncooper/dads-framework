import { expect, it } from "vitest";
import { buildEnterpriseSchema, ENTERPRISE_SUBJECT_KINDS } from "../../test-support/enterprise-schema.js";
import { compileAccessPolicy } from "../compile-access-policy.js";
import { compilePostgresCheck, compilePostgresCheckMany, compilePostgresLookup } from "./compile-postgres-policy.js";
import type { NormalizedPermissionCheck } from "./policy-model.js";

/**
 * PostgreSQL rejects a statement with a bound parameter its text never references
 * ("could not determine data type of parameter $n"). Subject-type pruning can
 * discard a whole plan after its literals were bound, so every emitted
 * statement must reference each of its parameters.
 */
function unreferencedParameters(text: string, count: number): readonly number[] {
  const missing: number[] = [];
  for (let index = 1; index <= count; index += 1) {
    if (!new RegExp(`\\$${String(index)}(?!\\d)`).test(text)) missing.push(index);
  }
  return missing;
}

it("references every bound parameter across pruned checks, batches, and lookups", () => {
  const problems: string[] = [];
  let prunedBatches = 0;
  for (let seed = 1; seed <= 24; seed += 1) {
    const { model } = compileAccessPolicy(buildEnterpriseSchema(seed));
    for (const definition of model.permissions) {
      const kindSets: readonly (readonly string[])[] = [
        ...ENTERPRISE_SUBJECT_KINDS.map((kind) => [kind]),
        ENTERPRISE_SUBJECT_KINDS,
      ];
      for (const kinds of kindSets) {
        const requests: NormalizedPermissionCheck[] = kinds.map((kind, index) => ({
          subject: { type: kind, id: `s${String(index)}` },
          resource: { type: definition.entity, id: "r" },
          permission: definition.wireName,
        }));
        const label = `seed ${String(seed)} ${definition.entity}#${definition.wireName} [${kinds.join(",")}]`;
        const batch = compilePostgresCheckMany(model, "ns", requests);
        // A shared root pruned to nothing decides its rows as a constant, binding nothing.
        if (/WHEN i\.resource_kind = \$\d+ AND i\.permission = \$\d+ THEN false/.test(batch.text)) prunedBatches += 1;
        const batchMissing = unreferencedParameters(batch.text, batch.values?.length ?? 0);
        if (batchMissing.length > 0) problems.push(`checkMany ${label}: $${batchMissing.join(", $")}`);
        for (const request of requests) {
          const check = compilePostgresCheck(model, "ns", request);
          const checkMissing = unreferencedParameters(check.text, check.values?.length ?? 0);
          if (checkMissing.length > 0) problems.push(`check ${label}: $${checkMissing.join(", $")}`);
          const lookup = compilePostgresLookup(model, "ns", {
            subject: request.subject,
            resourceType: definition.entity,
            permission: definition.wireName,
          });
          const lookupMissing = unreferencedParameters(lookup.text, lookup.values?.length ?? 0);
          if (lookupMissing.length > 0) problems.push(`lookup ${label}: $${lookupMissing.join(", $")}`);
        }
      }
    }
  }
  expect(problems).toEqual([]);
  // The schema must actually prune some batch branch to nothing, or this test proves nothing.
  expect(prunedBatches).toBeGreaterThan(0);
});
