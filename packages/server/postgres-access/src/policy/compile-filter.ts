import type { PermissionToken } from "@dads-framework/access";
import type { SubjectRef } from "@dads-framework/access/runtime";

import type {
  AuthorizationModelDefinition,
  CompiledPermissionExpression,
  NormalizedResourceLookup,
} from "./policy-model.js";
import { deriveAutoScopeColumns } from "./column-relations.js";
import { candidateDemandPredicate, type CandidateDemandInput } from "./candidate-demand-predicate.js";
import type { SqlReference } from "./compile-forward-policy.js";
import { compileReverseExpressionQuery, compileReversePermission } from "./compile-reverse-policy.js";
import { compileSharedFilter, SHARED_POLICY_BYTE_THRESHOLD } from "./compile-shared-point-check.js";
import { buildSubjectReachabilityScope, collectReferencedRelationsForPermission } from "./expression-sharing.js";
import {
  directSubjectReachability,
  type LazySqlParam,
  modelHasUsersetTargets,
  QueryBuilder,
  resolveArrowTargets,
  subjectReachability,
} from "./policy-sql.js";

const SQL_ID_COLUMN_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_]*(\.[a-zA-Z_][a-zA-Z0-9_]*)?$/;

export type PostgresAccessFilter = {
  readonly sql: string;
  readonly values: readonly unknown[];
};

type PostgresFilterQueryCommon = {
  readonly subject: SubjectRef;
  /** SQL column/expression for the candidate resource ID, e.g. `"documents.id"` or `"id"`. */
  readonly idColumn: string;
  /**
   * Optional mapping from parent relation wire name to foreign-key column on
   * the queried table (e.g. `{ workspace: "d.workspace_id" }`), or `"auto"` to
   * derive mappings automatically from `columnRelations` on `resourceType`.
   * Lets `compileFilter` resolve scope permissions directly at the parent level
   * instead of expanding every child tuple on broad lists.
   */
  readonly scopeColumns?: Readonly<Record<string, string>> | "auto";
  /** Starting `$N` placeholder index (default `1`) so callers can embed after existing `$1..$k` params. */
  readonly paramOffset?: number;
};

export type PostgresFilterQuery =
  | (PostgresFilterQueryCommon & {
      readonly permission: string;
      readonly resourceType: string;
    })
  | (PostgresFilterQueryCommon & {
      readonly permission: PermissionToken;
    });

export function resolvePostgresFilterTarget(query: PostgresFilterQuery): {
  readonly resourceType: string;
  readonly permission: string;
} {
  if ("resourceType" in query) {
    return { resourceType: query.resourceType, permission: query.permission };
  }
  return {
    resourceType: query.permission.entityWireName,
    permission: query.permission.permissionName,
  };
}

export type ValidatedPostgresFilterInput = {
  readonly idColumn: string;
  readonly paramOffset: number;
  readonly scopeColumns: Readonly<Record<string, string>> | undefined;
};

/** Validates `idColumn`, optional `scopeColumns`, and `paramOffset` before SQL compilation. */
export function validatePostgresFilterQuery(
  query: PostgresFilterQueryCommon & { readonly resourceType: string },
  model?: AuthorizationModelDefinition,
): ValidatedPostgresFilterInput {
  if (!SQL_ID_COLUMN_PATTERN.test(query.idColumn)) {
    throw new Error(
      `Invalid Postgres filter idColumn "${query.idColumn}": must be an unquoted identifier or table.column`,
    );
  }
  const scopeColumns =
    query.scopeColumns === "auto"
      ? model === undefined
        ? undefined
        : deriveAutoScopeColumns(model, query.resourceType, query.idColumn)
      : validatePgScopeColumns(query.scopeColumns);
  const paramOffset = query.paramOffset ?? 1;
  if (!Number.isSafeInteger(paramOffset) || paramOffset < 1) {
    throw new Error("Postgres filter paramOffset must be a positive safe integer");
  }
  return { idColumn: query.idColumn, paramOffset, scopeColumns };
}

function validatePgScopeColumns(
  scopeColumns: Readonly<Record<string, string>> | undefined,
): Readonly<Record<string, string>> | undefined {
  if (scopeColumns === undefined) return undefined;
  const entries = Object.entries(scopeColumns);
  if (entries.length === 0) return undefined;
  for (const [relation, column] of entries) {
    if (!SQL_ID_COLUMN_PATTERN.test(column)) {
      throw new Error(
        `Invalid Postgres filter scopeColumns["${relation}"] "${column}": must be an unquoted identifier or table.column`,
      );
    }
  }
  return scopeColumns;
}

/**
 * Compiles one permission into a self-contained SQL Boolean predicate for
 * embedding inside an application `WHERE (...)` clause.
 *
 * Uses pullable actor-first semi-joins backed by the covering
 * `dad_authorization_relationship_subject_lookup` index. When `scopeColumns`
 * is provided, parent-relation branches evaluate directly against the table's
 * foreign-key column so broad admin lists avoid expanding child tuples.
 */
export function compilePostgresFilter(
  model: AuthorizationModelDefinition,
  namespace: string,
  request: NormalizedResourceLookup,
  options: ValidatedPostgresFilterInput,
): PostgresAccessFilter {
  const builder = new QueryBuilder(options.paramOffset);
  const namespaceSql = builder.lazyValue(namespace);
  const subjectTypeSql = builder.value(request.subject.type);
  const subjectIdSql = builder.value(request.subject.id);
  const subject: SqlReference = { type: subjectTypeSql, id: subjectIdSql, entity: request.subject.type };
  const scope = buildSubjectReachabilityScope(
    model,
    collectReferencedRelationsForPermission(model, request.resourceType, request.permission),
    request.subject.type,
  );
  const usesUsersets = modelHasUsersetTargets(model) && scope.usersetRelations.length > 0;
  const reachCte = usesUsersets
    ? subjectReachability(namespaceSql(), subjectTypeSql, subjectIdSql, model, builder, scope)
    : directSubjectReachability(namespaceSql(), subjectTypeSql, subjectIdSql, model.columnRelations, builder, scope);

  const wrapSemiJoin = (column: string, innerSql: string, negated = false): string => {
    const withKeyword = usesUsersets || builder.hasRecursive ? "WITH RECURSIVE" : "WITH";
    const op = negated ? "NOT IN" : "IN";
    return `((${column})::text ${op} (${withKeyword} ${reachCte} SELECT allowed_resource.resource_id FROM (${innerSql}) allowed_resource))`;
  };

  if (options.scopeColumns !== undefined) {
    const definition = model.permissions.find(
      (candidate) => candidate.entity === request.resourceType && candidate.wireName === request.permission,
    );
    if (definition !== undefined) {
      const scopedSql = tryCompileScopedPostgresExpression(
        {
          model,
          builder,
          namespaceSql,
          entity: request.resourceType,
          idColumn: options.idColumn,
          scopeColumns: options.scopeColumns,
          wrapSemiJoin,
          subject,
        },
        definition.expression,
      );
      if (scopedSql !== undefined) {
        return Buffer.byteLength(scopedSql) > SHARED_POLICY_BYTE_THRESHOLD
          ? compileCandidateFilter(model, namespace, request, options)
          : Object.freeze({ sql: scopedSql, values: builder.values });
      }
    }
  }

  const allowedResourceIds = compileReversePermission(
    model,
    builder,
    namespaceSql,
    request.resourceType,
    request.permission,
    new Set(),
    { deduplicate: false, subject },
  );
  if (Buffer.byteLength(allowedResourceIds) > SHARED_POLICY_BYTE_THRESHOLD) {
    // A scoped filter never drops its scope for an actor-first set of every allowed id.
    return options.scopeColumns === undefined
      ? compileSharedFilter(model, namespace, request, options)
      : compileCandidateFilter(model, namespace, request, options);
  }
  return Object.freeze({
    sql: wrapSemiJoin(options.idColumn, allowedResourceIds),
    values: builder.values,
  });
}

/** The permission decided per candidate row, resource-first, on a fresh parameter list. */
function compileCandidateFilter(
  model: AuthorizationModelDefinition,
  namespace: string,
  request: NormalizedResourceLookup,
  options: ValidatedPostgresFilterInput,
): PostgresAccessFilter {
  const builder = new QueryBuilder(options.paramOffset);
  const sql = candidateDemandPredicate(
    {
      model,
      builder,
      namespace: builder.lazyValue(namespace),
      subject: {
        entity: request.subject.type,
        kind: builder.value(request.subject.type),
        id: builder.value(request.subject.id),
      },
      entity: request.resourceType,
      idColumn: options.idColumn,
    },
    { permission: request.permission },
  );
  return sql === "FALSE"
    ? Object.freeze({ sql, values: [] })
    : Object.freeze({ sql: `(${sql})`, values: builder.values });
}

type PostgresScopedContext = {
  readonly model: AuthorizationModelDefinition;
  readonly builder: QueryBuilder;
  readonly namespaceSql: LazySqlParam;
  readonly entity: string;
  readonly idColumn: string;
  readonly scopeColumns: Readonly<Record<string, string>>;
  readonly wrapSemiJoin: (column: string, innerSql: string, negated?: boolean) => string;
  readonly subject: SqlReference;
};

function candidateInput(ctx: PostgresScopedContext): CandidateDemandInput {
  return {
    model: ctx.model,
    builder: ctx.builder,
    namespace: ctx.namespaceSql,
    subject: { entity: ctx.subject.entity, kind: ctx.subject.type, id: ctx.subject.id },
    entity: ctx.entity,
    idColumn: ctx.idColumn,
  };
}

function tryCompileScopedPostgresExpression(
  ctx: PostgresScopedContext,
  expression: CompiledPermissionExpression,
): string | undefined {
  if (expression.kind === "exclude") {
    const includeSql = tryCompileScopedPostgresExpression(ctx, expression.include);
    if (includeSql === undefined) return undefined;
    // Decided per candidate: the excluded set is never enumerated actor-first.
    const excluded = candidateDemandPredicate(candidateInput(ctx), { expression: expression.exclude });
    return `(${includeSql} AND NOT ${excluded})`;
  }
  if (expression.kind === "through") {
    const column = ctx.scopeColumns[expression.relation];
    if (column === undefined) return undefined;
    const targets = resolveArrowTargets(ctx.model, ctx.entity, expression);
    const target = targets.length === 1 ? targets[0] : undefined;
    if (target === undefined) return undefined;
    const allowedScopes = compileReversePermission(
      ctx.model,
      ctx.builder,
      ctx.namespaceSql,
      target.entity,
      target.permission,
      new Set(),
      { deduplicate: false, subject: ctx.subject },
    );
    return ctx.wrapSemiJoin(column, allowedScopes);
  }
  if (expression.kind !== "any-of") return undefined;
  return tryCompileScopedPostgresAnyOf(ctx, expression.expressions);
}

function tryCompileScopedPostgresAnyOf(
  ctx: PostgresScopedContext,
  expressions: readonly CompiledPermissionExpression[],
): string | undefined {
  const scopedParts: string[] = [];
  const remainder: CompiledPermissionExpression[] = [];
  for (const child of expressions) {
    const part = tryCompileScopedPostgresExpression(ctx, child);
    if (part !== undefined) {
      scopedParts.push(part);
    } else {
      remainder.push(child);
    }
  }
  if (scopedParts.length === 0) return undefined;
  if (remainder.length > 0) {
    const restExpr: CompiledPermissionExpression =
      remainder.length === 1 && remainder[0] !== undefined ? remainder[0] : { kind: "any-of", expressions: remainder };
    const restIds = compileReverseExpressionQuery(
      ctx.model,
      ctx.builder,
      ctx.namespaceSql,
      ctx.entity,
      restExpr,
      new Set(),
      { deduplicate: false, subject: ctx.subject },
    );
    scopedParts.push(ctx.wrapSemiJoin(ctx.idColumn, restIds));
  }
  return `(${scopedParts.join(" OR ")})`;
}
