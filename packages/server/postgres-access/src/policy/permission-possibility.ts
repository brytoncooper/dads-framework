import type { AuthorizationModelDefinition, CompiledPermissionExpression } from "./policy-model.js";
import {
  canSubjectReachRelation,
  computeRelationSubjectReachability,
  type SubjectReachabilityMap,
} from "./expression-sharing.js";
import { permissionIdentity, resolveArrowTargets } from "./policy-sql.js";

/**
 * Which relations and permissions some subject of the given types could ever
 * satisfy, judged from declared targets alone. Anything impossible compiles to
 * nothing, so a pruned branch never binds a parameter.
 */
export type PermissionPossibility = {
  relation(entity: string, relation: string): boolean;
  permission(entity: string, permission: string): boolean;
  expression(entity: string, expression: CompiledPermissionExpression): boolean;
};

const cache = new WeakMap<AuthorizationModelDefinition, Map<string, PermissionPossibility>>();

/** `subjectTypes` undefined means any subject type: nothing is pruned by type. */
export function permissionPossibility(
  model: AuthorizationModelDefinition,
  subjectTypes: readonly string[] | undefined,
): PermissionPossibility {
  let byTypes = cache.get(model);
  if (byTypes === undefined) {
    byTypes = new Map();
    cache.set(model, byTypes);
  }
  const key = subjectTypes === undefined ? "*" : JSON.stringify([...new Set(subjectTypes)].sort());
  const known = byTypes.get(key);
  if (known !== undefined) return known;
  const computed = computePossibility(model, computeRelationSubjectReachability(model), subjectTypes);
  byTypes.set(key, computed);
  return computed;
}

function computePossibility(
  model: AuthorizationModelDefinition,
  reachability: SubjectReachabilityMap,
  subjectTypes: readonly string[] | undefined,
): PermissionPossibility {
  const possible = new Set<string>();
  const relation = (entity: string, name: string): boolean =>
    subjectTypes === undefined ||
    subjectTypes.some((type) => canSubjectReachRelation(reachability, entity, name, type));
  const permission = (entity: string, name: string): boolean => possible.has(permissionIdentity(entity, name));
  const expression = (entity: string, node: CompiledPermissionExpression): boolean => {
    switch (node.kind) {
      case "relation":
        return relation(entity, node.relation);
      case "any-of":
        return node.expressions.some((child) => expression(entity, child));
      case "all-of":
        return node.expressions.every((child) => expression(entity, child));
      case "exclude":
        return expression(entity, node.include);
      case "through":
      case "through-all":
        return resolveArrowTargets(model, entity, node).some((target) => permission(target.entity, target.permission));
    }
  };
  // Least fixed point: a recursive permission is possible only through a base case.
  let changed = true;
  while (changed) {
    changed = false;
    for (const definition of model.permissions) {
      const identity = permissionIdentity(definition.entity, definition.wireName);
      if (possible.has(identity) || !expression(definition.entity, definition.expression)) continue;
      possible.add(identity);
      changed = true;
    }
  }
  return { relation, permission, expression };
}
