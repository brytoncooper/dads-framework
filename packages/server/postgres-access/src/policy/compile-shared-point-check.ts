import type { CompiledAuthorizationQuery } from "./compile-postgres-policy.js";
import type { PostgresAccessFilter } from "./compile-filter.js";
import type {
  AuthorizationModelDefinition,
  CompiledPermissionExpression,
  NormalizedPermissionCheck,
  NormalizedResourceLookup,
} from "./policy-model.js";
import { analyzePermissionCycles } from "./permission-cycles.js";
import { buildSubjectReachabilityScope, computeRelationSubjectReachability } from "./expression-sharing.js";
import { SharedPolicyCompiler } from "./shared-policy-compiler.js";
import { DemandPlan } from "./demand-plan.js";
import { PerRowOperands } from "./shared-policy-per-row.js";
import { permissionPossibility } from "./permission-possibility.js";
import {
  directSubjectReachability,
  type LazySqlParam,
  modelHasUsersetTargets,
  QueryBuilder,
  subjectReachability,
} from "./policy-sql.js";

/** Byte threshold above which point, lookup, and filter compilers switch to CTE-shared plans. */
export const SHARED_POLICY_BYTE_THRESHOLD = 16 * 1024;

/** What an actor-first shared plan proves: a named permission or one of its operands. */
export type SharedPlanTarget = { readonly permission: string } | { readonly expression: CompiledPermissionExpression };

export type SharedPointBinding = {
  readonly namespace: LazySqlParam;
  readonly subjectKind: string;
  readonly subjectId: string;
  readonly subjectEntity: string;
  readonly resourceEntity: string;
  readonly target: SharedPlanTarget;
};

type CompiledSharedPlan = {
  readonly withClause: string;
  readonly allowed: string;
  readonly literal: (value: string) => string;
};

/**
 * Resource-first point evaluation for a policy whose forward expansion is
 * large: the plan is seeded with the one requested resource and walks only to
 * the parents it references, never evaluating the permission database-wide.
 */
export function compileSharedPointCheck(
  model: AuthorizationModelDefinition,
  namespace: string,
  check: NormalizedPermissionCheck,
): CompiledAuthorizationQuery & { readonly canPrepare: boolean } {
  const builder = new QueryBuilder();
  const plan = new DemandPlan({
    model,
    cycles: analyzePermissionCycles(model),
    builder,
    namespace: builder.lazyValue(namespace),
    literal: (value) => builder.literal(value),
    possible: permissionPossibility(model, [check.subject.type]),
  });
  const seed = `SELECT ${builder.value(check.subject.type)}::text AS subject_kind, ${builder.value(check.subject.id)}::text AS subject_id, ${builder.value(check.resource.id)}::text AS resource_id`;
  const proven = plan.root(check.resource.type, check.permission, seed);
  if (proven === null) {
    return { kind: "check", canPrepare: true, text: "SELECT false AS allowed", values: [] };
  }
  const ctes = plan.ctes();
  return {
    kind: "check",
    // The text depends only on the model and identity; the executor's
    // statement-cache byte cap decides whether it is worth preparing.
    canPrepare: true,
    text: `${builder.hasRecursive ? "WITH RECURSIVE" : "WITH"} ${ctes.join(",\n")}
      SELECT EXISTS (SELECT 1 FROM ${proven}) AS allowed`,
    values: builder.values,
  };
}

/** Compact actor-first lookup for policies whose inline reverse expansion is large. */
export function compileSharedLookup(
  model: AuthorizationModelDefinition,
  namespace: string,
  request: NormalizedResourceLookup,
): CompiledAuthorizationQuery {
  const builder = new QueryBuilder();
  const namespaceSql = builder.lazyValue(namespace);
  const compiled = compileSharedPointPlan(model, builder, {
    namespace: namespaceSql,
    subjectKind: builder.value(request.subject.type),
    subjectId: builder.value(request.subject.id),
    subjectEntity: request.subject.type,
    resourceEntity: request.resourceType,
    target: { permission: request.permission },
  });
  if (compiled === null) {
    return Object.freeze({ kind: "lookup", text: "SELECT ''::text AS resource_id WHERE false", values: [] });
  }
  const resourceKind = compiled.literal(request.resourceType);
  return Object.freeze({
    kind: "lookup",
    text: `${compiled.withClause}
      SELECT DISTINCT resource_id
      FROM ${compiled.allowed}
      WHERE resource_kind = ${resourceKind}
      ORDER BY resource_id`,
    values: builder.values,
  });
}

/** Compact SQL Boolean semi-join filter for policies whose inline filter expansion is large. */
export function compileSharedFilter(
  model: AuthorizationModelDefinition,
  namespace: string,
  request: NormalizedResourceLookup,
  options: { readonly idColumn: string; readonly paramOffset: number },
): PostgresAccessFilter {
  const builder = new QueryBuilder(options.paramOffset);
  const namespaceSql = builder.lazyValue(namespace);
  const compiled = compileSharedPointPlan(model, builder, {
    namespace: namespaceSql,
    subjectKind: builder.value(request.subject.type),
    subjectId: builder.value(request.subject.id),
    subjectEntity: request.subject.type,
    resourceEntity: request.resourceType,
    target: { permission: request.permission },
  });
  if (compiled === null) {
    return Object.freeze({ sql: "FALSE", values: [] });
  }
  const resourceKind = compiled.literal(request.resourceType);
  return Object.freeze({
    sql: `((${options.idColumn})::text IN (${compiled.withClause}
      SELECT resource_id
      FROM ${compiled.allowed}
      WHERE resource_kind = ${resourceKind}))`,
    values: builder.values,
  });
}

/**
 * An uncorrelated `SELECT resource_id` of every `resourceEntity` the subject
 * reaches for `target`, walked actor-first from the subject's own tuples and
 * memberships; `null` when no relationship can satisfy it.
 */
export function compileSharedAllowedSet(
  model: AuthorizationModelDefinition,
  builder: QueryBuilder,
  binding: SharedPointBinding,
): string | null {
  const compiled = compileSharedPointPlan(model, builder, binding);
  if (compiled === null) return null;
  return `${compiled.withClause}
      SELECT resource_id
      FROM ${compiled.allowed}
      WHERE resource_kind = ${compiled.literal(binding.resourceEntity)}`;
}

function compileSharedPointPlan(
  model: AuthorizationModelDefinition,
  builder: QueryBuilder,
  binding: SharedPointBinding,
): CompiledSharedPlan | null {
  const cycles = analyzePermissionCycles(model);
  const reachability = computeRelationSubjectReachability(model);
  const literals = new Map<string, string>();
  const literal = (value: string): string => {
    const existing = literals.get(value);
    if (existing !== undefined) return existing;
    const placeholder = builder.value(value);
    literals.set(value, placeholder);
    return placeholder;
  };
  const perRow = new PerRowOperands(model, cycles, builder, binding.namespace, literal, {
    entity: binding.subjectEntity,
    kind: binding.subjectKind,
    id: binding.subjectId,
  });
  const compiler = new SharedPolicyCompiler(
    model,
    cycles,
    reachability,
    builder,
    binding.namespace,
    binding.subjectEntity,
    perRow,
  );
  const { target } = binding;
  const allowed =
    "permission" in target
      ? compiler.permission(binding.resourceEntity, target.permission)
      : compiler.expression(binding.resourceEntity, target.expression);
  if (allowed === null) return null;
  const decidedPerRow = perRow.ctes();
  // Per-row CTEs follow the actor-first CTEs that seed them and are referenced
  // before their definition, which PostgreSQL allows only under RECURSIVE.
  if (decidedPerRow.length > 0) builder.markRecursive();
  const scope = buildSubjectReachabilityScope(model, compiler.referencedRelations, binding.subjectEntity);
  const usesUsersets = modelHasUsersetTargets(model) && scope.usersetRelations.length > 0;
  const reachable = usesUsersets
    ? subjectReachability(binding.namespace(), binding.subjectKind, binding.subjectId, model, builder, scope)
    : directSubjectReachability(
        binding.namespace(),
        binding.subjectKind,
        binding.subjectId,
        model.columnRelations,
        builder,
        scope,
      );
  const withKeyword = usesUsersets || builder.hasRecursive ? "WITH RECURSIVE" : "WITH";
  return {
    withClause: `${withKeyword} ${reachable}, ${[...compiler.queries, ...decidedPerRow].join(",\n")}`,
    allowed,
    literal: (value) => compiler.literal(value),
  };
}
