import type {
  AuthorizationModelDefinition,
  CompiledAuthorizationRelation,
  CompiledAuthorizationRelationTarget,
  CompiledPermissionExpression,
} from "./policy-model.js";
import { permissionIdentity, splitIdentity } from "./policy-sql.js";

/** One declared `(resource_kind, relation)` pair that `subject_reachable` may need to read. */
export type RelationPair = { readonly entity: string; readonly relation: string };

/** Narrowed relation filters for `subject_reachable` so unrelated wildcard/userset rows are skipped. */
export type SubjectReachabilityScope = {
  /** Relation names a direct or recursive `subject_reachable` row may carry. */
  readonly directRelations: readonly string[];
  /** `(resource_kind, relation)` rows that are userset subjects of a needed relation and so must recurse. */
  readonly usersetRelations: readonly RelationPair[];
  /** `(resource_kind, relation)` pairs whose wildcard tuples can match the subject type. */
  readonly wildcardRelations: readonly RelationPair[];
};

/**
 * Computes the `subject_reachable` filters for a set of referenced relations,
 * given as `permissionIdentity(entity, relation)` keys. Starting from those
 * pairs it follows only the `subject-set` targets they declare, so userset
 * recursion and wildcard reads stay on the `(resource_kind, relation)` pairs
 * the queried permission can actually reach. An undeclared pair fails open: it
 * keeps its wildcard read and pulls in every declared userset target.
 */
export function buildSubjectReachabilityScope(
  model: AuthorizationModelDefinition,
  referencedRelations: ReadonlySet<string>,
  subjectType: string | undefined,
): SubjectReachabilityScope {
  const declared = new Map<string, CompiledAuthorizationRelation>();
  for (const relation of model.relations) {
    declared.set(permissionIdentity(relation.entity, relation.wireName), relation);
  }
  const { needed, usersets } = closeOverUsersets(model, declared, referencedRelations);
  const wildcards = [...needed].filter((identity) => {
    const relation = declared.get(identity);
    return relation === undefined || relation.targets.some((target) => matchesWildcard(target, subjectType));
  });
  return {
    directRelations: [...new Set([...needed].map((identity) => splitIdentity(identity)[1]))].sort(),
    usersetRelations: toSortedPairs(usersets),
    wildcardRelations: toSortedPairs(wildcards),
  };
}

function closeOverUsersets(
  model: AuthorizationModelDefinition,
  declared: ReadonlyMap<string, CompiledAuthorizationRelation>,
  referencedRelations: ReadonlySet<string>,
): { readonly needed: ReadonlySet<string>; readonly usersets: ReadonlySet<string> } {
  const needed = new Set<string>();
  const usersets = new Set<string>();
  const pending = [...referencedRelations];
  let expandedUndeclared = false;
  for (let identity = pending.pop(); identity !== undefined; identity = pending.pop()) {
    if (needed.has(identity)) continue;
    needed.add(identity);
    const relation = declared.get(identity);
    let targets: readonly CompiledAuthorizationRelationTarget[] = relation?.targets ?? [];
    if (relation === undefined && !expandedUndeclared) {
      expandedUndeclared = true;
      targets = model.relations.flatMap((candidate) => candidate.targets);
    }
    for (const target of targets) {
      if (target.kind !== "subject-set") continue;
      const userset = permissionIdentity(target.entity, target.relation);
      usersets.add(userset);
      pending.push(userset);
    }
  }
  return { needed, usersets };
}

function matchesWildcard(target: CompiledAuthorizationRelationTarget, subjectType: string | undefined): boolean {
  return target.kind === "wildcard" && (subjectType === undefined || target.entity === subjectType);
}

function toSortedPairs(identities: Iterable<string>): readonly RelationPair[] {
  return [...new Set(identities)].sort().map((identity) => {
    const [entity, relation] = splitIdentity(identity);
    return { entity, relation };
  });
}

/**
 * Statically collects every `(entity, relation)` pair, as a
 * `permissionIdentity` key, that `(entity, permission)` reads from
 * `subject_reachable`. Arrow hop relations are read from the tuple table
 * directly and are not included.
 */
export function collectReferencedRelationsForPermission(
  model: AuthorizationModelDefinition,
  entity: string,
  permissionName: string,
): Set<string> {
  const referenced = new Set<string>();
  const visited = new Set<string>();
  visitPermissionRelations(model, entity, permissionName, visited, referenced);
  return referenced;
}

function visitPermissionRelations(
  model: AuthorizationModelDefinition,
  entity: string,
  permissionName: string,
  visited: Set<string>,
  referenced: Set<string>,
): void {
  const id = permissionIdentity(entity, permissionName);
  if (visited.has(id)) return;
  visited.add(id);
  const def = model.permissions.find((p) => p.entity === entity && p.wireName === permissionName);
  if (def !== undefined) {
    visitExpressionRelations(model, entity, def.expression, visited, referenced);
  }
}

function visitExpressionRelations(
  model: AuthorizationModelDefinition,
  entity: string,
  expression: CompiledPermissionExpression,
  visited: Set<string>,
  referenced: Set<string>,
): void {
  switch (expression.kind) {
    case "relation":
      referenced.add(permissionIdentity(entity, expression.relation));
      return;
    case "exclude":
      visitExpressionRelations(model, entity, expression.include, visited, referenced);
      visitExpressionRelations(model, entity, expression.exclude, visited, referenced);
      return;
    case "any-of":
    case "all-of":
      for (const child of expression.expressions) {
        visitExpressionRelations(model, entity, child, visited, referenced);
      }
      return;
    case "through":
    case "through-all":
      visitArrowRelations(model, entity, expression, visited, referenced);
  }
}

function visitArrowRelations(
  model: AuthorizationModelDefinition,
  entity: string,
  expression: Extract<CompiledPermissionExpression, { readonly kind: "through" | "through-all" }>,
  visited: Set<string>,
  referenced: Set<string>,
): void {
  if (expression.targets !== undefined) {
    for (const target of expression.targets) {
      visitPermissionRelations(model, target.entity, target.permission, visited, referenced);
    }
    return;
  }
  const relDef = model.relations.find((r) => r.entity === entity && r.wireName === expression.relation);
  if (relDef === undefined) return;
  for (const target of relDef.targets) {
    if (target.kind === "entity") {
      visitPermissionRelations(model, target.entity, expression.permission, visited, referenced);
    }
  }
}
