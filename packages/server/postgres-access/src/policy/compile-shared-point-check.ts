import type { CompiledAuthorizationQuery } from "./compile-postgres-policy.js";
import type { PostgresAccessFilter } from "./compile-filter.js";
import type {
  AuthorizationModelDefinition,
  NormalizedPermissionCheck,
  NormalizedResourceLookup,
} from "./policy-model.js";
import { analyzePermissionCycles } from "./permission-cycles.js";
import { buildSubjectReachabilityScope, computeRelationSubjectReachability } from "./expression-sharing.js";
import { SharedPolicyCompiler } from "./shared-policy-compiler.js";
import {
  directSubjectReachability,
  type LazySqlParam,
  modelHasUsersetTargets,
  QueryBuilder,
  subjectReachability,
} from "./policy-sql.js";

/** Byte threshold above which point, lookup, and filter compilers switch to CTE-shared plans. */
export const SHARED_POLICY_BYTE_THRESHOLD = 16 * 1024;

type SharedPointBinding = {
  readonly namespace: LazySqlParam;
  readonly subjectKind: string;
  readonly subjectId: string;
  readonly subjectEntity: string | undefined;
  readonly resourceEntity: string;
  readonly permission: string;
};

type CompiledSharedPlan = {
  readonly withClause: string;
  readonly allowed: string;
  readonly literal: (value: string) => string;
};

/** Compact Boolean point evaluation for a policy whose forward expansion is large. */
export function compileSharedPointCheck(
  model: AuthorizationModelDefinition,
  namespace: string,
  check: NormalizedPermissionCheck,
): CompiledAuthorizationQuery & { readonly canPrepare: false } {
  const builder = new QueryBuilder();
  const namespaceSql = builder.lazyValue(namespace);
  const compiled = compileSharedPointPlan(model, builder, {
    namespace: namespaceSql,
    subjectKind: builder.value(check.subject.type),
    subjectId: builder.value(check.subject.id),
    subjectEntity: check.subject.type,
    resourceEntity: check.resource.type,
    permission: check.permission,
  });
  if (compiled === null) {
    return { kind: "check", canPrepare: false, text: "SELECT false AS allowed", values: [] };
  }
  const resourceKind = compiled.literal(check.resource.type);
  const resourceId = builder.value(check.resource.id);
  return {
    kind: "check",
    canPrepare: false,
    text: `${compiled.withClause}
      SELECT EXISTS (
        SELECT 1 FROM ${compiled.allowed}
        WHERE resource_kind = ${resourceKind} AND resource_id = ${resourceId}
      ) AS allowed`,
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
    permission: request.permission,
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
    permission: request.permission,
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
 * Rows retain the actual persisted kind, including on nested arrow edges.
 * `subjectEntity` prunes branches the subject type cannot reach; pass it only
 * when every bound subject has that type, else `undefined` for no pruning.
 */
export function compileSharedPointRows(
  model: AuthorizationModelDefinition,
  builder: QueryBuilder,
  binding: SharedPointBinding,
): string {
  const empty = "SELECT ''::text AS resource_kind, ''::text AS resource_id WHERE false";
  // A plan pruned to nothing still binds its literals before it is discarded,
  // leaving parameters PostgreSQL cannot type. Probe on a scratch builder first.
  if (binding.subjectEntity !== undefined && isPrunedToNothing(model, binding)) return empty;
  const compiled = compileSharedPointPlan(model, builder, binding);
  if (compiled === null) return empty;
  return `${compiled.withClause}
    SELECT resource_kind, resource_id FROM ${compiled.allowed}`;
}

function isPrunedToNothing(model: AuthorizationModelDefinition, binding: SharedPointBinding): boolean {
  const scratch = new QueryBuilder();
  return compileSharedPointPlan(model, scratch, { ...binding, namespace: scratch.lazyValue("") }) === null;
}

function compileSharedPointPlan(
  model: AuthorizationModelDefinition,
  builder: QueryBuilder,
  binding: SharedPointBinding,
): CompiledSharedPlan | null {
  const cycles = analyzePermissionCycles(model);
  const reachability = computeRelationSubjectReachability(model);
  const compiler = new SharedPolicyCompiler(
    model,
    cycles,
    reachability,
    builder,
    binding.namespace,
    binding.subjectEntity,
  );
  const allowed = compiler.permission(binding.resourceEntity, binding.permission);
  if (allowed === null) return null;
  const scope = buildSubjectReachabilityScope(model, compiler.referencedRelations, binding.subjectEntity);
  const usesUsersets = modelHasUsersetTargets(model) && scope.usersetRelations.length > 0;
  const reachable = usesUsersets
    ? subjectReachability(
        binding.namespace(),
        binding.subjectKind,
        binding.subjectId,
        model.columnRelations,
        builder,
        scope,
      )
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
    withClause: `${withKeyword} ${reachable}, ${compiler.queries.join(",\n")}`,
    allowed,
    literal: (value) => compiler.literal(value),
  };
}
