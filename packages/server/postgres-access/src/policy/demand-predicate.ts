import type {
  AuthorizationModelDefinition,
  CompiledArrowTarget,
  CompiledColumnRelation,
  CompiledPermissionExpression,
} from "./policy-model.js";
import { findColumnRelation } from "./column-relations.js";
import { canonicalExpressionKey, flattenAssociative } from "./expression-sharing.js";
import type { PermissionPossibility } from "./permission-possibility.js";
import {
  directRelationMembershipCheck,
  type LazySqlParam,
  notExpired,
  type QueryBuilder,
  relationMembershipCheck,
  relationTargetCapabilities,
  resolveArrowTargets,
  TUPLES,
} from "./policy-sql.js";

/** What a per-candidate predicate needs from the plan that owns it. */
export type DemandPredicateContext = {
  readonly model: AuthorizationModelDefinition;
  readonly builder: QueryBuilder;
  readonly namespace: LazySqlParam;
  readonly literal: (value: string) => string;
  readonly possible: PermissionPossibility;
  /** CTE of `(subject_kind, subject_id, resource_id)` rows proven to hold `target`. */
  readonly okSource: (target: CompiledArrowTarget) => string;
};

/**
 * Compiles `expression` on `entity` into a Boolean over one candidate row
 * `row(subject_kind, subject_id, resource_id)`. Relations are primary-key
 * probes (wildcards included, never read across the database), `-` is
 * `AND NOT` and `&` is `AND` on the same row, and arrows join the target's
 * proven rows for the same actor. Impossible branches fold away unbound.
 */
export function compileDemandPredicate(
  context: DemandPredicateContext,
  entity: string,
  expression: CompiledPermissionExpression,
  row: string,
): string {
  if (!context.possible.expression(entity, expression)) return "false";
  switch (expression.kind) {
    case "relation":
      return relationPredicate(context, entity, expression.relation, row);
    case "any-of": {
      const parts = uniqueExpressions(flattenAssociative("any-of", expression.expressions))
        .filter((child) => context.possible.expression(entity, child))
        .map((child) => compileDemandPredicate(context, entity, child, row));
      return joinUnique(parts, " OR ");
    }
    case "all-of": {
      const parts = uniqueExpressions(flattenAssociative("all-of", expression.expressions)).map((child) =>
        compileDemandPredicate(context, entity, child, row),
      );
      return joinUnique(parts, " AND ");
    }
    case "exclude": {
      const include = compileDemandPredicate(context, entity, expression.include, row);
      if (!context.possible.expression(entity, expression.exclude)) return include;
      return `(${include} AND NOT ${compileDemandPredicate(context, entity, expression.exclude, row)})`;
    }
    case "through":
      return joinUnique(
        possibleTargets(context, entity, expression).map((target) =>
          arrowPredicate(context, entity, expression.relation, target, row),
        ),
        " OR ",
      );
    case "through-all":
      return everyPredicate(context, entity, expression, row);
  }
}

/** Declared targets of an arrow that some subject could satisfy. */
export function possibleTargets(
  context: Pick<DemandPredicateContext, "model" | "possible">,
  entity: string,
  expression: Extract<CompiledPermissionExpression, { readonly kind: "through" | "through-all" }>,
): readonly CompiledArrowTarget[] {
  return resolveArrowTargets(context.model, entity, expression).filter((target) =>
    context.possible.permission(target.entity, target.permission),
  );
}

/** Structurally repeated operands compile once; fresh aliases would defeat text dedupe. */
function uniqueExpressions(
  expressions: readonly CompiledPermissionExpression[],
): readonly CompiledPermissionExpression[] {
  const byKey = new Map<string, CompiledPermissionExpression>();
  for (const expression of expressions) byKey.set(canonicalExpressionKey(expression), expression);
  return [...byKey.values()];
}

function joinUnique(parts: readonly string[], joiner: string): string {
  const unique = [...new Set(parts)];
  if (unique.length === 0) return joiner === " AND " ? "true" : "false";
  return unique.length === 1 && unique[0] !== undefined ? unique[0] : `(${unique.join(joiner)})`;
}

function relationPredicate(context: DemandPredicateContext, entity: string, relation: string, row: string): string {
  const { model, literal } = context;
  const subjectKind = `${row}.subject_kind`;
  const subjectId = `${row}.subject_id`;
  const columnRel = findColumnRelation(model, entity, relation);
  if (columnRel !== undefined) {
    return `EXISTS (SELECT 1 FROM ${columnRel.table} col_tuple WHERE ${subjectKind} = ${literal(columnRel.targetEntity)} AND col_tuple.${columnRel.idColumn}::text = ${row}.resource_id AND col_tuple.${columnRel.targetIdColumn}::text = ${subjectId})`;
  }
  const { allowsUsersets, allowsWildcards } = relationTargetCapabilities(model, entity, relation);
  const args = [
    context.namespace(),
    subjectKind,
    subjectId,
    literal(entity),
    `${row}.resource_id`,
    literal(relation),
  ] as const;
  if (!allowsUsersets) return directRelationMembershipCheck(...args, allowsWildcards);
  context.builder.markRecursive();
  return relationMembershipCheck(...args, context.builder.usersetEdges(model));
}

/** `entity#relation -> target`: one stored edge of the declared target kind whose parent is proven for this actor. */
function arrowPredicate(
  context: DemandPredicateContext,
  entity: string,
  relation: string,
  target: CompiledArrowTarget,
  row: string,
): string {
  const proven = context.okSource(target);
  const edge = arrowEdge(context, entity, relation, target, row);
  if (edge === undefined) return "false";
  const alias = context.builder.throughAlias();
  return `EXISTS (SELECT 1 FROM ${edge.from(alias)} JOIN ${proven} proven_parent ON proven_parent.subject_kind = ${row}.subject_kind AND proven_parent.subject_id = ${row}.subject_id AND proven_parent.resource_id = ${edge.parentId(alias)} WHERE ${edge.where(alias)})`;
}

type ArrowEdge = {
  readonly from: (alias: string) => string;
  readonly where: (alias: string) => string;
  readonly parentId: (alias: string) => string;
};

/**
 * Stored `entity#relation` edges from the candidate in `row` to parents of
 * `target`'s kind, from the tuple table or a column-backed relation.
 */
export function arrowEdge(
  context: Pick<DemandPredicateContext, "model" | "namespace" | "literal">,
  entity: string,
  relation: string,
  target: CompiledArrowTarget,
  row: string,
): ArrowEdge | undefined {
  const columnRel = findColumnRelation(context.model, entity, relation);
  if (columnRel !== undefined) return columnEdge(columnRel, target, row);
  const { literal } = context;
  return {
    from: (alias) => `${TUPLES} ${alias}`,
    where: (alias) =>
      `${alias}.namespace = ${context.namespace()} AND ${alias}.resource_kind = ${literal(entity)} AND ${alias}.resource_id = ${row}.resource_id AND ${alias}.relation = ${literal(relation)} AND ${alias}.subject_kind = ${literal(target.entity)} AND ${alias}.subject_is_wildcard = false AND ${alias}.subject_relation = '' AND ${notExpired(alias)}`,
    parentId: (alias) => `${alias}.subject_id`,
  };
}

function columnEdge(
  columnRel: CompiledColumnRelation,
  target: CompiledArrowTarget,
  row: string,
): ArrowEdge | undefined {
  if (columnRel.targetEntity !== target.entity) return undefined;
  return {
    from: (alias) => `${columnRel.table} ${alias}`,
    where: (alias) =>
      `${alias}.${columnRel.idColumn}::text = ${row}.resource_id AND ${alias}.${columnRel.targetIdColumn} IS NOT NULL`,
    parentId: (alias) => `${alias}.${columnRel.targetIdColumn}::text`,
  };
}

/**
 * `every(relation).permission`: at least one direct edge, and no direct edge
 * (of any kind) whose parent is not proven for a declared target.
 */
function everyPredicate(
  context: DemandPredicateContext,
  entity: string,
  expression: Extract<CompiledPermissionExpression, { readonly kind: "through-all" }>,
  row: string,
): string {
  const { model, literal, builder } = context;
  const columnRel = findColumnRelation(model, entity, expression.relation);
  const targets = possibleTargets(context, entity, expression);
  const existsAlias = builder.throughAlias();
  const checkAlias = builder.throughAlias();
  const anyEdge = (
    alias: string,
  ): { readonly from: string; readonly where: string; readonly kind: string; readonly id: string } =>
    columnRel === undefined
      ? {
          from: `${TUPLES} ${alias}`,
          where: `${alias}.namespace = ${context.namespace()} AND ${alias}.resource_kind = ${literal(entity)} AND ${alias}.resource_id = ${row}.resource_id AND ${alias}.relation = ${literal(expression.relation)} AND ${alias}.subject_is_wildcard = false AND ${alias}.subject_relation = '' AND ${notExpired(alias)}`,
          kind: `${alias}.subject_kind`,
          id: `${alias}.subject_id`,
        }
      : {
          from: `${columnRel.table} ${alias}`,
          where: `${alias}.${columnRel.idColumn}::text = ${row}.resource_id AND ${alias}.${columnRel.targetIdColumn} IS NOT NULL`,
          kind: literal(columnRel.targetEntity),
          id: `${alias}.${columnRel.targetIdColumn}::text`,
        };
  const exists = anyEdge(existsAlias);
  const check = anyEdge(checkAlias);
  const allowed = targets.map(
    (target) =>
      `(${check.kind} = ${literal(target.entity)} AND EXISTS (SELECT 1 FROM ${context.okSource(target)} proven_parent WHERE proven_parent.subject_kind = ${row}.subject_kind AND proven_parent.subject_id = ${row}.subject_id AND proven_parent.resource_id = ${check.id}))`,
  );
  const allowedSql = allowed.length === 0 ? "false" : allowed.join(" OR ");
  return `(EXISTS (SELECT 1 FROM ${exists.from} WHERE ${exists.where}) AND NOT EXISTS (SELECT 1 FROM ${check.from} WHERE ${check.where} AND NOT (${allowedSql})))`;
}
