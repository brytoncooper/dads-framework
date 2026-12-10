import type {
  AuthorizationModelDefinition,
  CompiledArrowTarget,
  CompiledPermissionExpression,
  CompiledAuthorizationRelation,
} from "./policy-model.js";
import { permissionIdentity } from "./policy-sql.js";

/** Reachable subject entity wireNames per `(entity, relation)`, or `"any"` when unconstrained. */
export type SubjectReachabilityMap = ReadonlyMap<string, ReadonlySet<string>>;

/**
 * Produces a structural, order-invariant key for one permission expression.
 * Used to share identical sub-expressions across sibling permissions and branches.
 */
export function canonicalExpressionKey(expression: CompiledPermissionExpression): string {
  switch (expression.kind) {
    case "relation":
      return `r:${expression.relation}`;
    case "through":
    case "through-all":
      return `${expression.kind}:${expression.relation}->${expression.permission}${formatArrowTargetsKey(expression.targets)}`;
    case "exclude":
      return `ex:(${canonicalExpressionKey(expression.include)})-(${canonicalExpressionKey(expression.exclude)})`;
    case "any-of":
    case "all-of": {
      const flat = flattenAssociative(expression.kind, expression.expressions);
      const parts = [...new Set(flat.map(canonicalExpressionKey))].sort();
      return `${expression.kind}:(${parts.join(",")})`;
    }
  }
}

/** Flattens nested expressions of the same associative kind (`any-of` or `all-of`). */
export function flattenAssociative(
  kind: "any-of" | "all-of",
  expressions: readonly CompiledPermissionExpression[],
): readonly CompiledPermissionExpression[] {
  const flat: CompiledPermissionExpression[] = [];
  for (const child of expressions) {
    if (child.kind === kind) {
      flat.push(...flattenAssociative(kind, child.expressions));
    } else {
      flat.push(child);
    }
  }
  return flat;
}

function formatArrowTargetsKey(targets: readonly CompiledArrowTarget[] | undefined): string {
  if (targets === undefined) return "";
  const formatted = [...new Set(targets.map((target) => `${target.entity}#${target.permission}`))].sort();
  return `[${formatted.join(",")}]`;
}

/**
 * Computes the transitive set of subject entity types that can ever inhabit
 * each declared `(entity, relation)` directly, via wildcard, or via usersets.
 */
export function computeRelationSubjectReachability(model: AuthorizationModelDefinition): SubjectReachabilityMap {
  const reachability = new Map<string, Set<string>>();
  for (const relation of model.relations) {
    reachability.set(permissionIdentity(relation.entity, relation.wireName), collectDirectSubjectTypes(relation));
  }
  propagateUsersetReachability(model.relations, reachability);
  return reachability;
}

/**
 * Returns true when `subjectType` is allowed to match `(entity, relation)`.
 * Undeclared relations or omitted `subjectType` fail open (`true`) so callers
 * never prune a relation whose targets are unknown.
 */
export function canSubjectReachRelation(
  reachability: SubjectReachabilityMap,
  entity: string,
  relation: string,
  subjectType: string | undefined,
): boolean {
  if (subjectType === undefined) return true;
  const allowed = reachability.get(permissionIdentity(entity, relation));
  if (allowed === undefined) return true;
  return allowed.has(subjectType);
}

function collectDirectSubjectTypes(relation: CompiledAuthorizationRelation): Set<string> {
  const types = new Set<string>();
  for (const target of relation.targets) {
    if (target.kind === "entity" || target.kind === "wildcard") {
      types.add(target.entity);
    }
  }
  return types;
}

function propagateUsersetReachability(
  relations: readonly CompiledAuthorizationRelation[],
  reachability: Map<string, Set<string>>,
): void {
  let changed = true;
  while (changed) {
    changed = false;
    for (const relation of relations) {
      if (expandRelationUsersets(relation, reachability)) {
        changed = true;
      }
    }
  }
}

function expandRelationUsersets(
  relation: CompiledAuthorizationRelation,
  reachability: Map<string, Set<string>>,
): boolean {
  const key = permissionIdentity(relation.entity, relation.wireName);
  const current = reachability.get(key);
  if (current === undefined) return false;
  let added = false;
  for (const target of relation.targets) {
    if (target.kind !== "subject-set") continue;
    const nested = reachability.get(permissionIdentity(target.entity, target.relation));
    if (nested === undefined) {
      reachability.delete(key);
      return true;
    }
    if (mergeIntoSet(current, nested)) {
      added = true;
    }
  }
  return added;
}

function mergeIntoSet(target: Set<string>, source: ReadonlySet<string>): boolean {
  let added = false;
  for (const item of source) {
    if (!target.has(item)) {
      target.add(item);
      added = true;
    }
  }
  return added;
}

/** Narrowed relation filters for `subject_reachable` so unrelated wildcard/userset rows are skipped. */
export type SubjectReachabilityScope = {
  readonly directRelations: readonly string[];
  readonly usersetRelations: readonly string[];
  readonly wildcardRelations: readonly string[];
};

/** Computes the exact `subject_reachable` relation filters for a set of referenced relations. */
export function buildSubjectReachabilityScope(
  model: AuthorizationModelDefinition,
  referencedRelations: ReadonlySet<string>,
  subjectType: string | undefined,
): SubjectReachabilityScope {
  const usersetSet = collectModelUsersetRelations(model);
  const directSet = new Set<string>([...referencedRelations, ...usersetSet]);
  const wildcardSet = collectMatchingWildcardRelations(model, directSet, subjectType);
  return {
    directRelations: [...directSet].sort(),
    usersetRelations: [...usersetSet].sort(),
    wildcardRelations: [...wildcardSet].sort(),
  };
}

/** Statically collects every relation name reachable from `(entity, permission)`. */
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
      referenced.add(expression.relation);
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

function collectModelUsersetRelations(model: AuthorizationModelDefinition): Set<string> {
  const relations = new Set<string>();
  for (const relation of model.relations) {
    for (const target of relation.targets) {
      if (target.kind === "subject-set") {
        relations.add(target.relation);
      }
    }
  }
  return relations;
}

function collectMatchingWildcardRelations(
  model: AuthorizationModelDefinition,
  allowedRelations: ReadonlySet<string>,
  subjectType: string | undefined,
): Set<string> {
  const declared = new Set<string>();
  const wildcards = new Set<string>();
  for (const relation of model.relations) {
    declared.add(relation.wireName);
    if (!allowedRelations.has(relation.wireName)) continue;
    const hasMatchingWildcard = relation.targets.some(
      (target) => target.kind === "wildcard" && (subjectType === undefined || target.entity === subjectType),
    );
    if (hasMatchingWildcard) wildcards.add(relation.wireName);
  }
  for (const name of allowedRelations) {
    if (!declared.has(name)) wildcards.add(name);
  }
  return wildcards;
}
