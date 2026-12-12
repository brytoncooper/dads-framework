import type { PermissionToken } from "@dads-framework/access";
import type { SubjectRef } from "@dads-framework/access/runtime";

import type {
  AuthorizationModelDefinition,
  CompiledPermissionExpression,
  NormalizedResourceLookup,
} from "./policy-model.js";
import { deriveAutoScopeColumns } from "./column-relations.js";
import { allowedIdMembership, filterSetContext, type FilterSetContext } from "./filter-allowed-set.js";
import { QueryBuilder, resolveArrowTargets } from "./policy-sql.js";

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
 * Every branch is `column IN (<uncorrelated set>)`: PostgreSQL evaluates each
 * set once per statement, walked actor-first from the subject's own tuples
 * and memberships, and probes it per row, so planner cost never scales with
 * rows × policy size. With `scopeColumns`, parent-relation branches test the
 * table's foreign-key column against the parents the subject reaches, and a
 * `.unless()` exclusion is an anti-join against the excluded ids the subject
 * reaches.
 */
export function compilePostgresFilter(
  model: AuthorizationModelDefinition,
  namespace: string,
  request: NormalizedResourceLookup,
  options: ValidatedPostgresFilterInput,
): PostgresAccessFilter {
  const builder = new QueryBuilder(options.paramOffset);
  const ctx = filterSetContext(model, namespace, request, builder);
  const definition = model.permissions.find(
    (candidate) => candidate.entity === request.resourceType && candidate.wireName === request.permission,
  );
  const scoped =
    options.scopeColumns === undefined || definition === undefined
      ? undefined
      : scopedExpression(
          { sets: ctx, entity: request.resourceType, idColumn: options.idColumn, scopeColumns: options.scopeColumns },
          definition.expression,
        );
  const sql =
    scoped !== undefined
      ? scoped
      : allowedIdMembership(ctx, options.idColumn, request.resourceType, { permission: request.permission });
  return sql === null ? Object.freeze({ sql: "FALSE", values: [] }) : Object.freeze({ sql, values: builder.values });
}

type ScopedContext = {
  readonly sets: FilterSetContext;
  readonly entity: string;
  readonly idColumn: string;
  readonly scopeColumns: Readonly<Record<string, string>>;
};

/**
 * The expression over `scopeColumns`, `null` when it cannot hold for any row,
 * or `undefined` when it does not decompose onto them.
 */
function scopedExpression(ctx: ScopedContext, expression: CompiledPermissionExpression): string | null | undefined {
  if (expression.kind === "exclude") {
    const include = scopedExpression(ctx, expression.include);
    if (include === undefined || include === null) return include;
    const excluded = allowedIdMembership(ctx.sets, ctx.idColumn, ctx.entity, { expression: expression.exclude }, true);
    return excluded === null ? include : `(${include} AND ${excluded})`;
  }
  if (expression.kind === "through") {
    const column = ctx.scopeColumns[expression.relation];
    if (column === undefined) return undefined;
    const targets = resolveArrowTargets(ctx.sets.model, ctx.entity, expression);
    const target = targets.length === 1 ? targets[0] : undefined;
    if (target === undefined) return undefined;
    return allowedIdMembership(ctx.sets, column, target.entity, { permission: target.permission });
  }
  if (expression.kind !== "any-of") return undefined;
  return scopedAnyOf(ctx, expression.expressions);
}

/** Operands the scope columns cannot express, as a semi-join on the ids the subject reaches. */
function remainderMembership(ctx: ScopedContext, remainder: readonly CompiledPermissionExpression[]): string | null {
  const [only] = remainder;
  if (only === undefined) return null;
  const rest: CompiledPermissionExpression = remainder.length === 1 ? only : { kind: "any-of", expressions: remainder };
  return allowedIdMembership(ctx.sets, ctx.idColumn, ctx.entity, { expression: rest });
}

function scopedAnyOf(
  ctx: ScopedContext,
  expressions: readonly CompiledPermissionExpression[],
): string | null | undefined {
  const parts: string[] = [];
  const remainder: CompiledPermissionExpression[] = [];
  let decomposed = false;
  for (const child of expressions) {
    const part = scopedExpression(ctx, child);
    if (part === undefined) {
      remainder.push(child);
      continue;
    }
    decomposed = true;
    if (part !== null) parts.push(part);
  }
  if (!decomposed) return undefined;
  const restSql = remainderMembership(ctx, remainder);
  if (restSql !== null) parts.push(restSql);
  if (parts.length === 0) return null;
  return parts.length === 1 && parts[0] !== undefined ? parts[0] : `(${parts.join(" OR ")})`;
}
