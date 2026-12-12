import { describe, expect, it } from "vitest";
import type {
  AuthorizationModelDefinition,
  CompiledAuthorizationRelation,
  CompiledPermissionExpression,
} from "./policy-model.js";
import { compileSharedLookup } from "./compile-shared-point-check.js";
import { compilePostgresLookup } from "./compile-postgres-policy.js";
import {
  buildSubjectReachabilityScope,
  collectReferencedRelationsForPermission,
} from "./subject-reachability-scope.js";
import { permissionIdentity } from "./policy-sql.js";

function relation(
  entity: string,
  wireName: string,
  targets: CompiledAuthorizationRelation["targets"],
): CompiledAuthorizationRelation {
  return { authority: "grantable", entity, sourceName: wireName, wireName, targets };
}

function anyOf(...expressions: CompiledPermissionExpression[]): CompiledPermissionExpression {
  return { kind: "any-of", expressions };
}

const rel = (name: string): CompiledPermissionExpression => ({ kind: "relation", relation: name });
const through = (name: string, permission: string): CompiledPermissionExpression => ({
  kind: "through",
  relation: name,
  permission,
});

const user = { kind: "entity", entity: "user" } as const;
const anyUser = { kind: "wildcard", entity: "user" } as const;

/** `owner`, `admin`, `member`, and `public_viewer` are reused across entity kinds. */
const sharedNameModel: AuthorizationModelDefinition = {
  entities: ["user", "team", "org", "facility", "order", "product"].map((name) => ({
    sourceName: name,
    wireName: name,
  })),
  relations: [
    relation("team", "member", [user, { kind: "subject-set", entity: "team", relation: "member" }]),
    relation("org", "owner", [user]),
    relation("org", "admin", [user, { kind: "subject-set", entity: "team", relation: "member" }]),
    relation("org", "member", [user]),
    relation("org", "public_viewer", [anyUser]),
    relation("facility", "owner", [{ kind: "entity", entity: "org" }]),
    relation("facility", "admin", [user]),
    relation("facility", "member", [user]),
    relation("order", "owner", [{ kind: "entity", entity: "org" }]),
    relation("order", "facility", [{ kind: "entity", entity: "facility" }]),
    relation("order", "viewer", [user]),
    relation("product", "owner", [{ kind: "entity", entity: "org" }]),
    relation("product", "admin", [user]),
    relation("product", "public_viewer", [anyUser]),
  ],
  permissions: [
    { entity: "org", sourceName: "manage", wireName: "manage", expression: anyOf(rel("admin"), rel("owner")) },
    { entity: "org", sourceName: "view", wireName: "view", expression: anyOf(rel("owner"), rel("member")) },
    {
      entity: "facility",
      sourceName: "view",
      wireName: "view",
      expression: anyOf(rel("admin"), rel("member"), through("owner", "view")),
    },
    {
      entity: "order",
      sourceName: "view",
      wireName: "view",
      expression: anyOf(rel("viewer"), through("owner", "manage"), through("facility", "view")),
    },
    {
      entity: "product",
      sourceName: "view",
      wireName: "view",
      expression: anyOf(rel("admin"), rel("public_viewer"), through("owner", "view")),
    },
  ],
  lifecycle: [],
};

const subject = { type: "user", id: "user-1" };

/** Every bound value referenced by `pattern`'s first capture group (a `$N` index). */
function boundValues(text: string, values: readonly unknown[] | undefined, pattern: RegExp): unknown[] {
  return [...text.matchAll(pattern)].map((match) => values?.[Number(match[1]) - 1]);
}

describe("subject_reachable scope by (resource_kind, relation)", () => {
  it("recurses only through userset pairs the permission reaches, not every relation sharing the name", () => {
    const orderRefs = collectReferencedRelationsForPermission(sharedNameModel, "order", "view");
    expect([...orderRefs].sort()).toEqual(
      [
        permissionIdentity("facility", "admin"),
        permissionIdentity("facility", "member"),
        permissionIdentity("order", "viewer"),
        permissionIdentity("org", "admin"),
        permissionIdentity("org", "member"),
        permissionIdentity("org", "owner"),
      ].sort(),
    );
    const orderScope = buildSubjectReachabilityScope(sharedNameModel, orderRefs, "user");
    expect(orderScope.usersetRelations).toEqual([{ entity: "team", relation: "member" }]);
    expect(orderScope.wildcardRelations).toEqual([]);

    const productRefs = collectReferencedRelationsForPermission(sharedNameModel, "product", "view");
    const productScope = buildSubjectReachabilityScope(sharedNameModel, productRefs, "user");
    expect(productScope.usersetRelations).toEqual([]);
    expect(productScope.wildcardRelations).toEqual([{ entity: "product", relation: "public_viewer" }]);
  });

  // Contract 0.6.7: an undeclared relation admits no userset tuple, so it keeps
  // its wildcard read but contributes no userset recursion.
  it("keeps the wildcard read but never recurses for an undeclared referenced pair", () => {
    const scope = buildSubjectReachabilityScope(
      sharedNameModel,
      new Set([permissionIdentity("product", "undeclared")]),
      "user",
    );
    expect(scope.wildcardRelations).toEqual([{ entity: "product", relation: "undeclared" }]);
    expect(scope.usersetRelations).toEqual([]);
  });

  it("seeks wildcard tuples by resource kind and skips recursion when no userset is reachable", () => {
    const lookup = compilePostgresLookup(sharedNameModel, "tenant-a", {
      subject,
      resourceType: "product",
      permission: "view",
    });
    expect(lookup.text).not.toContain("child_relation");
    expect(
      boundValues(
        lookup.text,
        lookup.values,
        /direct_tuple\.subject_id = '' AND direct_tuple\.resource_kind = \$(\d+) AND direct_tuple\.relation = ANY/g,
      ),
    ).toEqual(["product"]);
  });

  it("filters userset recursion by (resource_kind, relation)", () => {
    // The actor-first subject_reachable plan serves lookups; point checks are resource-first.
    const check = compileSharedLookup(sharedNameModel, "tenant-a", {
      subject,
      resourceType: "order",
      permission: "view",
    });
    expect(boundValues(check.text, check.values, /child_relation\.resource_kind = \$(\d+)/g)).toEqual(["team"]);
  });
});

describe("shared policy hops and relation CTEs carry resource_kind", () => {
  // The actor-first shared plan serves lookups; point checks are resource-first.
  const check = compileSharedLookup(sharedNameModel, "tenant-a", {
    subject,
    resourceType: "order",
    permission: "view",
  });

  it("pins every hop to its resource kind and target kind", () => {
    const hopKinds = boundValues(check.text, check.values, /AND tuple\.resource_kind = \$(\d+)/g);
    expect(new Set(hopKinds)).toEqual(new Set(["order", "facility"]));
    const reachedKinds = boundValues(check.text, check.values, /reached\.resource_kind = \$(\d+)/g);
    expect(new Set(reachedKinds)).toEqual(new Set(["org", "facility"]));
    expect(hopKinds).toHaveLength(3);
  });

  it("reads subject_reachable relations by resource kind", () => {
    const reads = [
      ...check.text.matchAll(/FROM subject_reachable WHERE resource_kind = \$(\d+) AND relation (?:=|IN)/g),
    ];
    const plainReads = check.text.match(/FROM subject_reachable WHERE relation/g) ?? [];
    expect(plainReads).toEqual([]);
    expect(new Set(reads.map((match) => check.values?.[Number(match[1]) - 1]))).toEqual(
      new Set(["order", "org", "facility"]),
    );
  });

  it("emits no two identical CTE bodies for relation names shared across kinds", () => {
    const lookup = compileSharedLookup(sharedNameModel, "tenant-a", {
      subject,
      resourceType: "order",
      permission: "view",
    });
    const bodies = lookup.text
      .split(/point_policy_\d+\(resource_kind, resource_id\) AS MATERIALIZED \(/)
      .slice(1)
      .map((body) => body.replace(/point_policy_\d+/g, "P"));
    expect(bodies.length).toBeGreaterThan(1);
    expect(new Set(bodies).size).toBe(bodies.length);
  });
});
