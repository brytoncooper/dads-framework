import type { AuthorizationModelDefinition, NormalizedResourceLookup } from "./policy-model.js";
import type { SqlReference } from "./compile-forward-policy.js";
import { compileReverseExpressionQuery, compileReversePermission } from "./compile-reverse-policy.js";
import {
  compileSharedAllowedSet,
  SHARED_POLICY_BYTE_THRESHOLD,
  type SharedPlanTarget,
} from "./compile-shared-point-check.js";
import { buildSubjectReachabilityScope, collectReferencedRelationsForPermission } from "./expression-sharing.js";
import { directSubjectReachability, modelHasUsersetTargets, QueryBuilder, subjectReachability } from "./policy-sql.js";
import type { SubjectReachabilityScope } from "./subject-reachability-scope.js";

/** One filter statement's subject and parameter list; every set it emits is bound to them. */
export type FilterSetContext = {
  readonly model: AuthorizationModelDefinition;
  readonly namespace: string;
  readonly request: NormalizedResourceLookup;
  readonly builder: QueryBuilder;
  readonly scope: SubjectReachabilityScope;
};

export function filterSetContext(
  model: AuthorizationModelDefinition,
  namespace: string,
  request: NormalizedResourceLookup,
  builder: QueryBuilder,
): FilterSetContext {
  const referenced = collectReferencedRelationsForPermission(model, request.resourceType, request.permission);
  return {
    model,
    namespace,
    request,
    builder,
    scope: buildSubjectReachabilityScope(model, referenced, request.subject.type),
  };
}

/**
 * `(column)::text [NOT] IN (<set>)` for the ids of `entity` the subject reaches for
 * `target`, or `null` when no relationship can. The set is uncorrelated, so
 * PostgreSQL computes it once per statement and probes it per row; it is
 * walked actor-first from the subject's own tuples and memberships, never the
 * whole relationship table. Small sets inline their reverse SQL; large ones
 * use the CTE-shared plan.
 */
export function allowedIdMembership(
  ctx: FilterSetContext,
  column: string,
  entity: string,
  target: SharedPlanTarget,
  /** `NOT IN`: an anti-join against the reached ids, for `.unless()` exclusions. */
  negated = false,
): string | null {
  const op = negated ? "NOT IN" : "IN";
  const inline = new QueryBuilder(ctx.builder.nextPlaceholder);
  const inlineSet = inlineAllowedSet(ctx, inline, entity, target);
  if (Buffer.byteLength(inlineSet) <= SHARED_POLICY_BYTE_THRESHOLD) {
    ctx.builder.absorb(inline);
    return `((${column})::text ${op} (${inlineSet}))`;
  }
  const shared = new QueryBuilder(ctx.builder.nextPlaceholder);
  const sharedSet = compileSharedAllowedSet(ctx.model, shared, {
    namespace: shared.lazyValue(ctx.namespace),
    subjectKind: shared.value(ctx.request.subject.type),
    subjectId: shared.value(ctx.request.subject.id),
    subjectEntity: ctx.request.subject.type,
    resourceEntity: entity,
    target,
  });
  if (sharedSet === null) return null;
  ctx.builder.absorb(shared);
  return `((${column})::text ${op} (${sharedSet}))`;
}

function inlineAllowedSet(
  ctx: FilterSetContext,
  builder: QueryBuilder,
  entity: string,
  target: SharedPlanTarget,
): string {
  const namespaceSql = builder.lazyValue(ctx.namespace);
  const subjectKind = builder.value(ctx.request.subject.type);
  const subjectId = builder.value(ctx.request.subject.id);
  const subject: SqlReference = { type: subjectKind, id: subjectId, entity: ctx.request.subject.type };
  const options = { deduplicate: false, subject };
  const ids =
    "permission" in target
      ? compileReversePermission(ctx.model, builder, namespaceSql, entity, target.permission, new Set(), options)
      : compileReverseExpressionQuery(ctx.model, builder, namespaceSql, entity, target.expression, new Set(), options);
  const usesUsersets = modelHasUsersetTargets(ctx.model) && ctx.scope.usersetRelations.length > 0;
  const reachable = usesUsersets
    ? subjectReachability(namespaceSql(), subjectKind, subjectId, ctx.model, builder, ctx.scope)
    : directSubjectReachability(namespaceSql(), subjectKind, subjectId, ctx.model.columnRelations, builder, ctx.scope);
  const withKeyword = usesUsersets || builder.hasRecursive ? "WITH RECURSIVE" : "WITH";
  return `${withKeyword} ${reachable} SELECT allowed_resource.resource_id FROM (${ids}) allowed_resource`;
}
