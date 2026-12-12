import { describe, expect, it } from "vitest";
import type { AuthorizationModelDefinition, CompiledPermissionExpression } from "./policy-model.js";
import {
  buildSubjectReachabilityScope,
  canonicalExpressionKey,
  canSubjectReachRelation,
  collectReferencedRelationsForPermission,
  computeRelationSubjectReachability,
  flattenAssociative,
} from "./expression-sharing.js";
import { compilePostgresFilter, validatePostgresFilterQuery } from "./compile-filter.js";
import { compilePostgresCheck, compilePostgresLookup } from "./compile-postgres-policy.js";
import { compileSharedPointCheck } from "./compile-shared-point-check.js";

function createDeepDiamondModel(): AuthorizationModelDefinition {
  const repeatedThrough = (permission: string): CompiledPermissionExpression => ({
    kind: "through",
    relation: "parent",
    permission,
  });
  const sharedOrgBranch = (): CompiledPermissionExpression => ({
    kind: "any-of",
    expressions: [
      { kind: "relation", relation: "owner" },
      { kind: "relation", relation: "admin" },
      { kind: "relation", relation: "viewer" },
      { kind: "relation", relation: "device_only" },
    ],
  });
  const deepBranches = Array.from({ length: 12 }, (_, index) => ({
    entity: "layer",
    sourceName: `branch_${String(index)}`,
    wireName: `branch_${String(index)}`,
    expression: {
      kind: "any-of" as const,
      expressions: [
        repeatedThrough("read_a"),
        repeatedThrough("read_b"),
        { kind: "relation" as const, relation: "device_only" },
      ],
    },
  }));
  return {
    entities: [
      { sourceName: "user", wireName: "user" },
      { sourceName: "device", wireName: "device" },
      { sourceName: "group", wireName: "group" },
      { sourceName: "org", wireName: "org" },
      { sourceName: "layer", wireName: "layer" },
      { sourceName: "leaf", wireName: "leaf" },
    ],
    relations: [
      {
        authority: "grantable",
        entity: "group",
        sourceName: "member",
        wireName: "member",
        targets: [
          { kind: "entity", entity: "user" },
          { kind: "subject-set", entity: "group", relation: "member" },
        ],
      },
      {
        authority: "grantable",
        entity: "org",
        sourceName: "owner",
        wireName: "owner",
        targets: [{ kind: "entity", entity: "user" }],
      },
      {
        authority: "grantable",
        entity: "org",
        sourceName: "admin",
        wireName: "admin",
        targets: [{ kind: "subject-set", entity: "group", relation: "member" }],
      },
      {
        authority: "grantable",
        entity: "org",
        sourceName: "viewer",
        wireName: "viewer",
        targets: [{ kind: "wildcard", entity: "user" }],
      },
      {
        authority: "system",
        entity: "org",
        sourceName: "device_only",
        wireName: "device_only",
        targets: [{ kind: "entity", entity: "device" }],
      },
      {
        authority: "system",
        entity: "layer",
        sourceName: "parent",
        wireName: "parent",
        targets: [{ kind: "entity", entity: "org" }],
      },
      {
        authority: "system",
        entity: "layer",
        sourceName: "device_only",
        wireName: "device_only",
        targets: [{ kind: "entity", entity: "device" }],
      },
      {
        authority: "system",
        entity: "leaf",
        sourceName: "layer",
        wireName: "layer",
        targets: [{ kind: "entity", entity: "layer" }],
      },
      {
        authority: "system",
        entity: "leaf",
        sourceName: "device_only",
        wireName: "device_only",
        targets: [{ kind: "entity", entity: "device" }],
      },
    ],
    permissions: [
      { entity: "org", sourceName: "read_a", wireName: "read_a", expression: sharedOrgBranch() },
      { entity: "org", sourceName: "read_b", wireName: "read_b", expression: sharedOrgBranch() },
      ...deepBranches,
      {
        entity: "leaf",
        sourceName: "view",
        wireName: "view",
        expression: {
          kind: "any-of",
          expressions: deepBranches.map((branch) => ({
            kind: "through" as const,
            relation: "layer",
            permission: branch.wireName,
          })),
        },
      },
      {
        entity: "leaf",
        sourceName: "device_view",
        wireName: "device_view",
        expression: { kind: "relation", relation: "device_only" },
      },
    ],
    lifecycle: [],
  };
}

describe("expression-sharing helpers", () => {
  it("produces identical keys across reordered and nested associative expressions", () => {
    const left: CompiledPermissionExpression = {
      kind: "any-of",
      expressions: [
        {
          kind: "any-of",
          expressions: [
            { kind: "relation", relation: "b" },
            { kind: "relation", relation: "a" },
          ],
        },
        { kind: "relation", relation: "c" },
        { kind: "relation", relation: "a" },
      ],
    };
    const right: CompiledPermissionExpression = {
      kind: "any-of",
      expressions: [
        { kind: "relation", relation: "c" },
        { kind: "relation", relation: "a" },
        { kind: "relation", relation: "b" },
      ],
    };
    expect(canonicalExpressionKey(left)).toBe(canonicalExpressionKey(right));
    expect(flattenAssociative("any-of", left.expressions)).toHaveLength(4);
  });

  it("computes transitive userset subject reachability and fails open on undeclared relations", () => {
    const model = createDeepDiamondModel();
    const reachability = computeRelationSubjectReachability(model);
    expect(canSubjectReachRelation(reachability, "org", "admin", "user")).toBe(true);
    expect(canSubjectReachRelation(reachability, "org", "admin", "device")).toBe(false);
    expect(canSubjectReachRelation(reachability, "org", "viewer", "user")).toBe(true);
    expect(canSubjectReachRelation(reachability, "org", "device_only", "user")).toBe(false);
    expect(canSubjectReachRelation(reachability, "org", "device_only", "device")).toBe(true);
    expect(canSubjectReachRelation(reachability, "org", "undeclared", "user")).toBe(true);
    expect(canSubjectReachRelation(reachability, "org", "device_only", undefined)).toBe(true);
  });

  it("scopes subject_reachable to referenced relations, matching wildcards, and declared usersets", () => {
    const model = createDeepDiamondModel();
    const deviceRefs = collectReferencedRelationsForPermission(model, "leaf", "device_view");
    const deviceScope = buildSubjectReachabilityScope(model, deviceRefs, "device");
    // leaf#device_only accepts no userset, so nothing recurses for this permission.
    expect(deviceScope.usersetRelations).toEqual([]);
    expect(deviceScope.directRelations).toEqual(["device_only"]);
    expect(deviceScope.wildcardRelations).toEqual([]);

    const userRefs = collectReferencedRelationsForPermission(model, "org", "read_a");
    const userScope = buildSubjectReachabilityScope(model, userRefs, "user");
    expect(userScope.wildcardRelations).toEqual([{ entity: "org", relation: "viewer" }]);
    expect(userScope.usersetRelations).toEqual([{ entity: "group", relation: "member" }]);
    expect(userScope.directRelations).toEqual(["admin", "device_only", "member", "owner", "viewer"]);
  });
});

describe("shared CTE deduplication and subject pruning", () => {
  it("shares structurally identical sub-expressions and switches large lookups/filters to compact CTE plans", () => {
    const model = createDeepDiamondModel();
    const subject = { type: "user", id: "user-1" };

    const check = compilePostgresCheck(model, "tenant-a", {
      subject,
      resource: { type: "leaf", id: "leaf-1" },
      permission: "view",
    });
    const lookup = compilePostgresLookup(model, "tenant-a", {
      subject,
      resourceType: "leaf",
      permission: "view",
    });
    const filter = compilePostgresFilter(
      model,
      "tenant-a",
      { subject, resourceType: "leaf", permission: "view" },
      validatePostgresFilterQuery({ subject, resourceType: "leaf", idColumn: "leaves.id", paramOffset: 5 }),
    );

    expect(check.text).toContain("point_policy_ok_0");
    // Every permission node is decided once however many diamond paths reach it.
    const decided = [...check.text.matchAll(/(point_policy_ok_\d+)\(/g)].map((match) => match[1]);
    expect(new Set(decided).size).toBe(decided.length);
    expect(decided.length).toBeLessThanOrEqual(model.permissions.length);
    expect(check.values).not.toContain("device_only");

    expect(lookup.text).toContain("point_policy_0");
    expect(lookup.text.length).toBeLessThan(8 * 1024);
    expect(lookup.values).not.toContain("device_only");

    expect(filter.sql.startsWith("((leaves.id)::text IN (")).toBe(true);
    expect(filter.sql).toContain("point_policy_0");
    expect(filter.sql).not.toMatch(/\$[1-4](?!\d)/);
    expect(filter.sql).toContain("$5");
    expect(filter.sql.length).toBeLessThan(8 * 1024);
    expect(filter.values).not.toContain("device_only");
  });

  it("collapses permissions unreachable by the subject type to constant false", () => {
    const model = createDeepDiamondModel();
    const user = { type: "user", id: "user-1" };
    const device = { type: "device", id: "dev-1" };

    const denied = compileSharedPointCheck(model, "tenant-a", {
      subject: user,
      resource: { type: "leaf", id: "leaf-1" },
      permission: "device_view",
    });
    expect(denied.text).toBe("SELECT false AS allowed");
    expect(denied.values).toEqual([]);

    const allowed = compileSharedPointCheck(model, "tenant-a", {
      subject: device,
      resource: { type: "leaf", id: "leaf-1" },
      permission: "device_view",
    });
    expect(allowed.text).toContain("point_policy_ok_0");
    expect(allowed.values).toContain("device_only");
  });
});
