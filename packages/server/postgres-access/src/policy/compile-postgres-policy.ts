import { compactBatch } from "./compact-batch.js";
import type {
  AuthorizationModelDefinition,
  NormalizedPermissionCheck,
  NormalizedResourceLookup,
} from "./policy-model.js";
import type { PostgresQuery } from "../postgres-types.js";
import { compileSharedBatch } from "./compile-linear-batch.js";
import {
  compileSharedLookup,
  compileSharedPointCheck,
  SHARED_POLICY_BYTE_THRESHOLD,
} from "./compile-shared-point-check.js";
import { compileReversePermission } from "./compile-reverse-policy.js";
import { analyzePermissionCycles } from "./permission-cycles.js";
import { buildSubjectReachabilityScope } from "./expression-sharing.js";
import {
  compileForwardPermission,
  countRecursiveClauses,
  createForwardContext,
  type SqlReference,
} from "./compile-forward-policy.js";
import { permissionIdentity, QueryBuilder, splitIdentity, subjectReachability } from "./policy-sql.js";

export type CompiledAuthorizationQuery = PostgresQuery & {
  readonly kind: "check" | "check-many" | "lookup" | "subject-lookup" | "candidate-predicate";
};

export type PostgresAuthorizationCandidateBinding = {
  readonly tableAlias: "dad_authorization_candidate";
  readonly resourceIdColumn: "resource_id";
};

/** Fixed outer binding used only by named integration adapters. */
export const POSTGRES_AUTHORIZATION_CANDIDATE_BINDING: PostgresAuthorizationCandidateBinding = Object.freeze({
  tableAlias: "dad_authorization_candidate",
  resourceIdColumn: "resource_id",
});

/** Compiles one permission decision into a parameterized Postgres Boolean query. */
export function compilePostgresCheck(
  model: AuthorizationModelDefinition,
  namespace: string,
  request: NormalizedPermissionCheck,
): CompiledAuthorizationQuery & { readonly canPrepare: boolean } {
  const builder = new QueryBuilder();
  const context = createForwardContext(model, builder, namespace, {
    type: builder.value(request.subject.type),
    id: builder.value(request.subject.id),
    entity: request.subject.type,
  });
  const resource: SqlReference = {
    type: builder.value(request.resource.type),
    id: builder.value(request.resource.id),
    entity: request.resource.type,
  };
  const expression = compileForwardPermission(context, resource, request.permission);
  if (Buffer.byteLength(expression) > SHARED_POLICY_BYTE_THRESHOLD || countRecursiveClauses(expression) > 6)
    return largePointCheck(model, namespace, request);
  return Object.freeze({
    kind: "check",
    text: `SELECT (${expression}) AS allowed`,
    values: builder.values,
    // Prepare bounded ordinary and recursive single-check plans so PostgreSQL
    // reuses compiled execution plans across repeated checks.
    canPrepare: builder.hasRecursive
      ? builder.values.length <= 24 && builder.throughCount <= 2
      : builder.values.length <= 9 && builder.throughCount <= 2,
  });
}

function largePointCheck(model: AuthorizationModelDefinition, namespace: string, request: NormalizedPermissionCheck) {
  const shared = compileSharedPointCheck(model, namespace, request);
  if (Buffer.byteLength(shared.text) <= SHARED_POLICY_BYTE_THRESHOLD) return shared;
  // Bind scalar IDs so a cached point template never captures the first caller.
  const builder = new QueryBuilder();
  const row = `SELECT 0, ${builder.value(request.subject.type)}::text, ${builder.value(request.subject.id)}::text, ${builder.value(request.resource.type)}::text, ${builder.value(request.resource.id)}::text, ${builder.value(request.permission)}::text`;
  const text = compactBatch(model, namespace, checkManyIdentities([request]), row, builder, "point");
  if (text === undefined || text.length >= shared.text.length) return shared;
  return Object.freeze({ kind: "check" as const, canPrepare: true, text, values: builder.values });
}

/** Per-request columns of the ordinal input relation; they are only ever bound as parameters. */
export type CheckManyInput = {
  readonly ordinals: readonly number[];
  readonly subjectKinds: readonly string[];
  readonly subjectIds: readonly string[];
  readonly resourceKinds: readonly string[];
  readonly resourceIds: readonly string[];
  readonly permissions: readonly string[];
};

/** One `(resource type, permission)` identity with the sorted distinct subject types that query it. */
export type CheckManyIdentity = {
  readonly identity: string;
  readonly subjectTypes: readonly string[];
};

/**
 * Distinct identities in first-appearance order, each with its batch's subject types.
 * Together they fix the SQL text: branches are pruned per subject type, so the
 * subject-type sets must be part of any cache key derived from this value.
 */
export function checkManyIdentities(requests: readonly NormalizedPermissionCheck[]): readonly CheckManyIdentity[] {
  const subjectTypesByIdentity = new Map<string, Set<string>>();
  for (const request of requests) {
    const identity = permissionIdentity(request.resource.type, request.permission);
    const subjectTypes = subjectTypesByIdentity.get(identity) ?? new Set<string>();
    subjectTypes.add(request.subject.type);
    subjectTypesByIdentity.set(identity, subjectTypes);
  }
  return [...subjectTypesByIdentity].map(([identity, subjectTypes]) => ({
    identity,
    subjectTypes: [...subjectTypes].sort(),
  }));
}

/** Splits requests into the per-request input columns of one batch. */
export function checkManyInput(requests: readonly NormalizedPermissionCheck[]): CheckManyInput {
  return {
    ordinals: requests.map((_, ordinal) => ordinal),
    subjectKinds: requests.map((request) => request.subject.type),
    subjectIds: requests.map((request) => request.subject.id),
    resourceKinds: requests.map((request) => request.resource.type),
    resourceIds: requests.map((request) => request.resource.id),
    permissions: requests.map((request) => request.permission),
  };
}

/** One ordinal input relation and one SQL statement preserve input ordering and duplicates. */
export function compilePostgresCheckMany(
  model: AuthorizationModelDefinition,
  namespace: string,
  requests: readonly NormalizedPermissionCheck[],
): CompiledAuthorizationQuery & { readonly canPrepare: boolean } {
  return compileCheckManyForIdentities(model, namespace, checkManyIdentities(requests), checkManyInput(requests));
}

/** Compiles a batch whose text depends only on the ordered identities; `input` is bound as array parameters. */
export function compileCheckManyForIdentities(
  model: AuthorizationModelDefinition,
  namespace: string,
  identities: readonly CheckManyIdentity[],
  input: CheckManyInput,
): CompiledAuthorizationQuery & { readonly canPrepare: boolean } {
  const builder = new QueryBuilder();
  const namespaceSql = builder.lazyValue(namespace);
  const rows = (builder: QueryBuilder) =>
    `SELECT * FROM unnest(${builder.value(input.ordinals)}::integer[], ${builder.value(input.subjectKinds)}::text[], ${builder.value(input.subjectIds)}::text[], ${builder.value(input.resourceKinds)}::text[], ${builder.value(input.resourceIds)}::text[], ${builder.value(input.permissions)}::text[])`;
  const inputRows = rows(builder);
  // Every identity shares one resource-first plan. Inline per-row forward
  // branches multiply their planner cost by the batch size, which pushes even
  // tiny batches past PostgreSQL's JIT thresholds.
  const shared = compileSharedBatch(
    model,
    analyzePermissionCycles(model),
    builder,
    namespaceSql,
    identities.map(({ identity, subjectTypes }) => {
      const [resourceType, permission] = splitIdentity(identity);
      return { resourceType, permission, subjectTypes };
    }),
  );
  const branches = identities.map(({ identity }) => shared.decisions.get(JSON.stringify(splitIdentity(identity))));
  const joinSql = shared.join === "" ? "" : ` ${shared.join}`;
  const text = `WITH${builder.hasRecursive ? " RECURSIVE" : ""} input(ordinal, subject_kind, subject_id, resource_kind, resource_id, permission) AS (${inputRows})${shared.ctes.map((query) => `, ${query}`).join("")} SELECT i.ordinal AS ordinal, CASE ${branches.join(" ")} ELSE false END AS allowed FROM input i${joinSql} ORDER BY i.ordinal`;
  if (Buffer.byteLength(text) > SHARED_POLICY_BYTE_THRESHOLD) {
    const compact = new QueryBuilder();
    const sql = compactBatch(model, namespace, identities, rows(compact), compact, "batch");
    if (sql !== undefined && sql.length < text.length)
      return Object.freeze({ kind: "check-many", text: sql, values: compact.values, canPrepare: true });
  }
  return Object.freeze({
    kind: "check-many",
    text,
    values: builder.values,
    // The statement text depends only on the identities; the executor's
    // statement-cache byte cap decides whether it is worth preparing.
    canPrepare: true,
  });
}

/**
 * Computes allowed IDs actor-first from the reverse subject index. It never
 * enumerates every resource of a kind in application memory or SQL.
 */
export function compilePostgresLookup(
  model: AuthorizationModelDefinition,
  namespace: string,
  request: NormalizedResourceLookup,
): CompiledAuthorizationQuery {
  const builder = new QueryBuilder();
  const namespaceSql = builder.lazyValue(namespace);
  const subject: SqlReference = {
    type: builder.value(request.subject.type),
    id: builder.value(request.subject.id),
    entity: request.subject.type,
  };
  const referenced = new Set<string>();
  const allowedResourceIds = compileReversePermission(
    model,
    builder,
    namespaceSql,
    request.resourceType,
    request.permission,
    new Set(),
    { subject, referenced, rootDeduplicatedByCaller: true },
  );
  if (Buffer.byteLength(allowedResourceIds) > SHARED_POLICY_BYTE_THRESHOLD) {
    return compileSharedLookup(model, namespace, request);
  }
  // Only relations that generate rows: operands decided per row never enter the closure.
  const scope = buildSubjectReachabilityScope(model, referenced, request.subject.type);
  // Keep the recursive work table on the outer side of each indexed hop.
  // Flattening the LATERAL probe can scan the namespace once per iteration.
  return Object.freeze({
    kind: "lookup",
    text: `WITH RECURSIVE ${subjectReachability(namespaceSql(), subject.type, subject.id, model, builder, scope)} SELECT DISTINCT allowed_resource.resource_id FROM (${allowedResourceIds}) allowed_resource ORDER BY allowed_resource.resource_id`,
    values: builder.values,
  });
}

/**
 * Compiles one descriptor's permission against the fixed integration candidate
 * binding. The caller supplies neither SQL text nor an identifier.
 */
export function compilePostgresCandidatePredicate(
  model: AuthorizationModelDefinition,
  namespace: string,
  request: NormalizedResourceLookup,
  options?: { readonly idColumn?: string; readonly paramOffset?: number },
): CompiledAuthorizationQuery {
  const builder = new QueryBuilder(options?.paramOffset ?? 1);
  const context = createForwardContext(model, builder, namespace, {
    type: builder.value(request.subject.type),
    id: builder.value(request.subject.id),
    entity: request.subject.type,
  });
  const idColumn =
    options?.idColumn ??
    `${POSTGRES_AUTHORIZATION_CANDIDATE_BINDING.tableAlias}.${POSTGRES_AUTHORIZATION_CANDIDATE_BINDING.resourceIdColumn}`;
  const expression = compileForwardPermission(
    context,
    {
      type: builder.value(request.resourceType),
      id: idColumn,
      entity: request.resourceType,
    },
    request.permission,
  );
  return Object.freeze({
    kind: "candidate-predicate",
    text: `(${expression})`,
    values: builder.values,
  });
}
