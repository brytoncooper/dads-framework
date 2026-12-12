import type {
  AuthorizationModelDefinition,
  CompiledArrowTarget,
  CompiledPermissionExpression,
} from "./policy-model.js";
import { analyzePermissionCycles, type PermissionCyclePlan } from "./permission-cycles.js";
import { compileRecursiveReverseLookup } from "./compile-recursive-policy.js";
import { compileForwardExpression, type SqlReference } from "./compile-forward-policy.js";
import { generatorFirst } from "./wildcard-generation.js";
import { findColumnRelation } from "./column-relations.js";
import {
  type LazySqlParam,
  notExpired,
  permissionIdentity,
  resolveArrowTargets,
  TUPLES,
  type QueryBuilder,
} from "./policy-sql.js";

type ReverseContext = {
  readonly model: AuthorizationModelDefinition;
  readonly cycles: PermissionCyclePlan;
  readonly builder: QueryBuilder;
  readonly namespace: LazySqlParam;
  readonly active: Set<string>;
  readonly deduplicate: boolean;
  readonly subject: SqlReference | undefined;
  readonly referenced: Set<string> | undefined;
};

export type ReverseCompileOptions = {
  /**
   * When `false`, skips redundant `DISTINCT`/`UNION` deduplication on positive
   * branches because the caller evaluates the subquery inside an `IN (...)`
   * semi-join. Defaults to `true`.
   */
  readonly deduplicate?: boolean;
  /**
   * The bound subject. When given, `&` generates rows from one operand and
   * `-` from its include only; the other operands are decided per row, so a
   * wildcard operand never enumerates the namespace.
   */
  readonly subject?: SqlReference;
  /** Receives `entity\0relation` of every relation the plan reads from `subject_reachable`. */
  readonly referenced?: Set<string>;
  /**
   * The caller dedupes the result itself (`SELECT DISTINCT ...`), so the root
   * `|` and arrow skip their own DISTINCT/UNION pass over every reached id.
   * Inner hops still dedupe, so duplicates never compound across hops.
   */
  readonly rootDeduplicatedByCaller?: boolean;
};

/** Compiles the set of resource IDs matching one permission expression. */
export function compileReverseExpressionQuery(
  model: AuthorizationModelDefinition,
  builder: QueryBuilder,
  namespace: LazySqlParam,
  entity: string,
  expression: CompiledPermissionExpression,
  active: Set<string>,
  options?: ReverseCompileOptions,
): string {
  const context: ReverseContext = {
    model,
    cycles: analyzePermissionCycles(model),
    builder,
    namespace,
    active,
    deduplicate: options?.deduplicate ?? true,
    subject: options?.subject,
    referenced: options?.referenced,
  };
  return compileReverseExpression(context, entity, expression);
}

/** Compiles the set of resource IDs a subject may use for one permission. */
export function compileReversePermission(
  model: AuthorizationModelDefinition,
  builder: QueryBuilder,
  namespace: LazySqlParam,
  entity: string,
  permissionName: string,
  active: Set<string>,
  options?: ReverseCompileOptions,
): string {
  const context: ReverseContext = {
    model,
    cycles: analyzePermissionCycles(model),
    builder,
    namespace,
    active,
    deduplicate: options?.deduplicate ?? true,
    subject: options?.subject,
    referenced: options?.referenced,
  };
  return compileReversePermissionNode(context, entity, permissionName, options?.rootDeduplicatedByCaller === true);
}

function compileReversePermissionNode(
  context: ReverseContext,
  entity: string,
  permissionName: string,
  rootDeduplicatedByCaller = false,
): string {
  const definition = context.model.permissions.find(
    (candidate) => candidate.wireName === permissionName && candidate.entity === entity,
  );
  if (!definition) throw new Error(`Postgres policy cannot find permission ${permissionName}.`);
  const scc = context.cycles.sccFor(entity, permissionName);
  if (scc !== undefined) {
    return compileRecursiveReverseLookup({
      model: context.model,
      builder: context.builder,
      namespace: context.namespace,
      entryEntity: entity,
      entryPermission: permissionName,
      scc,
      compileExpression: (nodeEntity, expression) => compileReverseExpression(context, nodeEntity, expression),
    });
  }
  const identity = permissionIdentity(entity, permissionName);
  if (context.active.has(identity))
    throw new Error("Postgres SQL compilation does not support a cycle through permissions.");
  context.active.add(identity);
  try {
    return rootDeduplicatedByCaller
      ? compileUndeduplicatedRoot(context, entity, definition.expression)
      : compileReverseExpression(context, entity, definition.expression);
  } finally {
    context.active.delete(identity);
  }
}

function compileReverseExpression(
  context: ReverseContext,
  entity: string,
  expression: CompiledPermissionExpression,
): string {
  if (expression.kind === "relation") {
    context.referenced?.add(permissionIdentity(entity, expression.relation));
    const resourceKind = context.builder.value(entity);
    const relation = context.builder.value(expression.relation);
    return `SELECT subject_reachable.resource_id FROM subject_reachable WHERE subject_reachable.resource_kind = ${resourceKind} AND subject_reachable.relation = ${relation}`;
  }
  if (expression.kind === "through") {
    const targets = resolveArrowTargets(context.model, entity, expression);
    return compileReverseThrough(context, entity, expression.relation, targets);
  }
  if (expression.kind === "through-all") {
    const targets = resolveArrowTargets(context.model, entity, expression);
    return compileReverseThroughAll(context, entity, expression.relation, targets);
  }
  if (expression.kind === "exclude") return compileReverseExclude(context, entity, expression);
  return compileReverseOperands(context, entity, expression);
}

/** The root's `|` operands and arrow hops, left for the caller's single DISTINCT. */
function compileUndeduplicatedRoot(
  context: ReverseContext,
  entity: string,
  expression: CompiledPermissionExpression,
): string {
  if (expression.kind === "any-of") {
    return expression.expressions
      .map((child) => `(${compileUndeduplicatedRoot(context, entity, child)})`)
      .join(" UNION ALL ");
  }
  if (expression.kind === "through") {
    return resolveArrowTargets(context.model, entity, expression)
      .map((target) => `(${compileReverseThroughBranch(context, entity, expression.relation, target, false)})`)
      .join(" UNION ALL ");
  }
  return compileReverseExpression(context, entity, expression);
}

function compileReverseExclude(
  context: ReverseContext,
  entity: string,
  expression: Extract<CompiledPermissionExpression, { kind: "exclude" }>,
): string {
  const include = compileReverseExpression(context, entity, expression.include);
  if (context.subject !== undefined) {
    return keptWhere(include, `NOT (${decidedPerRow(context, entity, expression.exclude)})`);
  }
  const exclude = compileReverseExpression(context, entity, expression.exclude);
  return `(${include}) EXCEPT (${exclude})`;
}

function compileReverseOperands(
  context: ReverseContext,
  entity: string,
  expression: Extract<CompiledPermissionExpression, { kind: "any-of" | "all-of" }>,
): string {
  if (expression.kind === "all-of" && context.subject !== undefined) {
    const [generator, ...rest] = generatorFirst(context.model, entity, expression.expressions);
    if (generator !== undefined && rest.length > 0) {
      const generated = compileReverseExpression(context, entity, generator);
      return keptWhere(generated, rest.map((operand) => `(${decidedPerRow(context, entity, operand)})`).join(" AND "));
    }
  }
  const operator = expression.kind === "any-of" ? (context.deduplicate ? "UNION" : "UNION ALL") : "INTERSECT";
  return expression.expressions
    .map((child) => `(${compileReverseExpression(context, entity, child)})`)
    .join(` ${operator} `);
}

/** Generated rows that also satisfy a per-row predicate over `kept.resource_id`. */
function keptWhere(generated: string, predicate: string): string {
  return `SELECT kept.resource_id FROM (${generated}) kept WHERE ${predicate}`;
}

/** Decides `expression` for the generated row `kept` and the bound subject. */
function decidedPerRow(context: ReverseContext, entity: string, expression: CompiledPermissionExpression): string {
  if (context.subject === undefined) throw new Error("Per-row reverse filtering needs a bound subject");
  return compileForwardExpression(
    {
      model: context.model,
      cycles: context.cycles,
      builder: context.builder,
      namespace: context.namespace,
      subject: context.subject,
      active: new Set(),
    },
    { type: context.builder.value(entity), id: "kept.resource_id", entity },
    expression,
  );
}

function compileReverseThrough(
  context: ReverseContext,
  entity: string,
  relationName: string,
  targets: readonly CompiledArrowTarget[],
): string {
  const branches = targets.map((target) => compileReverseThroughBranch(context, entity, relationName, target));
  const joiner = context.deduplicate ? " UNION " : " UNION ALL ";
  return branches.length === 1 && branches[0] !== undefined
    ? branches[0]
    : branches.map((branch) => `(${branch})`).join(joiner);
}

function compileReverseThroughBranch(
  context: ReverseContext,
  entity: string,
  relationName: string,
  target: CompiledArrowTarget,
  distinct = true,
): string {
  const { builder } = context;
  const throughAlias = builder.throughAlias();
  const select = distinct ? "SELECT DISTINCT" : "SELECT";
  const relatedResourceIds = compileReversePermissionNode(context, target.entity, target.permission);
  const columnRel = findColumnRelation(context.model, entity, relationName);
  if (columnRel !== undefined) {
    if (!context.deduplicate) {
      return `SELECT ${throughAlias}.${columnRel.idColumn}::text AS resource_id
        FROM (${relatedResourceIds}) related_resource
        JOIN ${columnRel.table} ${throughAlias}
          ON ${throughAlias}.${columnRel.targetIdColumn}::text = related_resource.resource_id`;
    }
    return `${select} match.resource_id
      FROM (${relatedResourceIds}) related_resource
      CROSS JOIN LATERAL (
        SELECT ${throughAlias}.${columnRel.idColumn}::text AS resource_id
        FROM ${columnRel.table} ${throughAlias}
        WHERE ${throughAlias}.${columnRel.targetIdColumn}::text = related_resource.resource_id
        OFFSET 0
      ) match`;
  }
  const namespace = context.namespace();
  const resourceKind = builder.value(entity);
  const relation = builder.value(relationName);
  const relatedKind = builder.value(target.entity);
  if (!context.deduplicate) {
    return `SELECT ${throughAlias}.resource_id
      FROM (${relatedResourceIds}) related_resource
      JOIN ${TUPLES} ${throughAlias}
        ON ${throughAlias}.namespace = ${namespace}
        AND ${throughAlias}.resource_kind = ${resourceKind}
        AND ${throughAlias}.relation = ${relation}
        AND ${throughAlias}.subject_kind = ${relatedKind}
        AND ${throughAlias}.subject_id = related_resource.resource_id
        AND ${throughAlias}.subject_is_wildcard = false
        AND ${throughAlias}.subject_relation = ''
        AND ${notExpired(throughAlias)}`;
  }
  // Keep the reached IDs on the outer side of this hop. Without the
  // fence Postgres can re-run the inner permission chain for each found
  // resource, particularly when tuple statistics lag writes.
  return `${select} match.resource_id
    FROM (${relatedResourceIds}) related_resource
    CROSS JOIN LATERAL (
      SELECT ${throughAlias}.resource_id
      FROM ${TUPLES} ${throughAlias}
      WHERE ${throughAlias}.namespace = ${namespace}
        AND ${throughAlias}.resource_kind = ${resourceKind}
        AND ${throughAlias}.relation = ${relation}
        AND ${throughAlias}.subject_kind = ${relatedKind}
        AND ${throughAlias}.subject_id = related_resource.resource_id
        AND ${throughAlias}.subject_is_wildcard = false
        AND ${throughAlias}.subject_relation = ''
        AND ${notExpired(throughAlias)}
      OFFSET 0
    ) match`;
}

function compileReverseThroughAll(
  context: ReverseContext,
  entity: string,
  relationName: string,
  targets: readonly CompiledArrowTarget[],
): string {
  const { builder } = context;
  const candidates = compileReverseThrough(context, entity, relationName, targets);
  const allAlias = builder.throughAlias();
  const columnRel = findColumnRelation(context.model, entity, relationName);
  if (columnRel !== undefined && targets[0] !== undefined) {
    const allowedIds = compileReversePermissionNode(context, targets[0].entity, targets[0].permission);
    return `SELECT DISTINCT candidate.resource_id
      FROM (${candidates}) candidate
      WHERE NOT EXISTS (
        SELECT 1
        FROM ${columnRel.table} ${allAlias}
        WHERE ${allAlias}.${columnRel.idColumn}::text = candidate.resource_id
          AND ${allAlias}.${columnRel.targetIdColumn} IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM (${allowedIds}) allowed_target
            WHERE allowed_target.resource_id = ${allAlias}.${columnRel.targetIdColumn}::text
          )
      )`;
  }
  const namespace = context.namespace();
  const resourceKind = builder.value(entity);
  const relation = builder.value(relationName);
  const allowedChecks = targets.map((target) => {
    const targetKind = builder.value(target.entity);
    const allowedIds = compileReversePermissionNode(context, target.entity, target.permission);
    return `(${allAlias}.subject_kind = ${targetKind} AND EXISTS (SELECT 1 FROM (${allowedIds}) allowed_target WHERE allowed_target.resource_id = ${allAlias}.subject_id))`;
  });
  return `SELECT DISTINCT candidate.resource_id
    FROM (${candidates}) candidate
    WHERE NOT EXISTS (
      SELECT 1
      FROM ${TUPLES} ${allAlias}
      WHERE ${allAlias}.namespace = ${namespace}
        AND ${allAlias}.resource_kind = ${resourceKind}
        AND ${allAlias}.resource_id = candidate.resource_id
        AND ${allAlias}.relation = ${relation}
        AND ${allAlias}.subject_is_wildcard = false
        AND ${allAlias}.subject_relation = ''
        AND ${notExpired(allAlias)}
        AND NOT (${allowedChecks.join(" OR ")})
    )`;
}
