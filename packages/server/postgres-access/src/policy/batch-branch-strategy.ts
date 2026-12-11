import type { AuthorizationModelDefinition } from "./policy-model.js";
import { readLinearPath } from "./compile-linear-check.js";
import { SHARED_POLICY_BYTE_THRESHOLD } from "./compile-shared-point-check.js";
import type { PermissionCyclePlan } from "./permission-cycles.js";
import { compileForwardPermission, countRecursiveClauses, type ForwardContext } from "./compile-forward-policy.js";
import { QueryBuilder } from "./policy-sql.js";

const decisions = new WeakMap<AuthorizationModelDefinition, Map<string, boolean>>();

/**
 * Whether one batch identity compiles through the shared linear branch rather
 * than an inline forward expression. The decision is structural: it depends on
 * the model, namespace binding, and identity only, so it is computed once per
 * compiled model instead of compiling a throwaway probe on every batch.
 */
export function shouldUseSharedBatchBranch(
  model: AuthorizationModelDefinition,
  cycles: PermissionCyclePlan,
  namespace: string,
  resourceType: string,
  permission: string,
): boolean {
  let byIdentity = decisions.get(model);
  if (byIdentity === undefined) {
    byIdentity = new Map();
    decisions.set(model, byIdentity);
  }
  const key = JSON.stringify([namespace, resourceType, permission]);
  const known = byIdentity.get(key);
  if (known !== undefined) return known;
  const decision = probeSharedBatchBranch(model, cycles, namespace, resourceType, permission);
  byIdentity.set(key, decision);
  return decision;
}

function probeSharedBatchBranch(
  model: AuthorizationModelDefinition,
  cycles: PermissionCyclePlan,
  namespace: string,
  resourceType: string,
  permission: string,
): boolean {
  if (readLinearPath(model, resourceType, permission) !== undefined) {
    return true;
  }
  const probeBuilder = new QueryBuilder();
  const probeContext: ForwardContext = {
    model,
    cycles,
    builder: probeBuilder,
    namespace: probeBuilder.lazyValue(namespace),
    subject: {
      type: "i.subject_kind",
      id: "i.subject_id",
      entity: resourceType,
    },
    active: new Set(),
  };
  const probeSql = compileForwardPermission(
    probeContext,
    { type: "i.resource_kind", id: "i.resource_id", entity: resourceType },
    permission,
  );
  return Buffer.byteLength(probeSql) > SHARED_POLICY_BYTE_THRESHOLD || countRecursiveClauses(probeSql) > 6;
}
