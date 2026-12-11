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

export {
  buildSubjectReachabilityScope,
  collectReferencedRelationsForPermission,
  type RelationPair,
  type SubjectReachabilityScope,
} from "./subject-reachability-scope.js";
