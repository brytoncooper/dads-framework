import type { CompiledArrowTarget, CompiledColumnRelation } from "./policy-model.js";
import { notExpired, TUPLES } from "./policy-sql.js";

export type LiteralFn = (value: string) => string;

export function buildColumnThroughSql(columnRel: CompiledColumnRelation, child: string, literal: LiteralFn): string {
  const entitySql = literal(columnRel.entity);
  const targetKindSql = literal(columnRel.targetEntity);
  return `SELECT DISTINCT ${entitySql}::text AS resource_kind, parent.resource_id
    FROM ${child} reached
    CROSS JOIN LATERAL (
      SELECT col_tuple.${columnRel.idColumn}::text AS resource_id
      FROM ${columnRel.table} col_tuple
      WHERE reached.resource_kind = ${targetKindSql}
        AND col_tuple.${columnRel.targetIdColumn}::text = reached.resource_id
      OFFSET 0
    ) parent`;
}

/**
 * One `entity#relation -> target` hop. Both ends are pinned to their declared
 * kinds so the lateral probe seeks the full subject-lookup index prefix
 * `(namespace, subject_kind, subject_id, resource_kind, relation)` and never
 * fans out into other entity types that reuse the same relation name.
 */
export function buildTupleThroughSql(options: {
  readonly entity: string;
  readonly child: string;
  readonly relationName: string;
  readonly target: CompiledArrowTarget;
  readonly namespace: string;
  readonly literal: LiteralFn;
}): string {
  const relation = options.literal(options.relationName);
  const resourceKind = options.literal(options.entity);
  const targetKind = options.literal(options.target.entity);
  return `SELECT DISTINCT parent.resource_kind, parent.resource_id
    FROM ${options.child} reached
    CROSS JOIN LATERAL (
      SELECT tuple.resource_kind, tuple.resource_id
      FROM ${TUPLES} tuple
      WHERE tuple.namespace = ${options.namespace}
        AND reached.resource_kind = ${targetKind}
        AND tuple.subject_kind = reached.resource_kind
        AND tuple.subject_id = reached.resource_id
        AND tuple.resource_kind = ${resourceKind}
        AND tuple.relation = ${relation}
        AND tuple.subject_is_wildcard = false
        AND tuple.subject_relation = ''
        AND ${notExpired("tuple")}
      OFFSET 0
    ) parent`;
}

export function buildColumnThroughAllSql(columnRel: CompiledColumnRelation, child: string, literal: LiteralFn): string {
  const entitySql = literal(columnRel.entity);
  const targetKindSql = literal(columnRel.targetEntity);
  return `SELECT DISTINCT ${entitySql}::text AS resource_kind, col_cand.${columnRel.idColumn}::text AS resource_id
    FROM ${child} reached
    JOIN ${columnRel.table} col_cand
      ON reached.resource_kind = ${targetKindSql}
      AND col_cand.${columnRel.targetIdColumn}::text = reached.resource_id
    WHERE NOT EXISTS (
      SELECT 1
      FROM ${columnRel.table} col_all
      WHERE col_all.${columnRel.idColumn} = col_cand.${columnRel.idColumn}
        AND col_all.${columnRel.targetIdColumn} IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM ${child} allowed_parent
          WHERE allowed_parent.resource_kind = ${targetKindSql}
            AND allowed_parent.resource_id = col_all.${columnRel.targetIdColumn}::text
        )
    )`;
}

export function buildThroughAllParentCheck(
  target: CompiledArrowTarget,
  child: string | null,
  polymorphic: boolean,
  literal: LiteralFn,
): string {
  if (child === null) return "false";
  if (!polymorphic) {
    return `EXISTS (SELECT 1 FROM ${child} allowed_parent WHERE allowed_parent.resource_kind = all_tuple.subject_kind AND allowed_parent.resource_id = all_tuple.subject_id)`;
  }
  const targetKind = literal(target.entity);
  return `(all_tuple.subject_kind = ${targetKind} AND EXISTS (SELECT 1 FROM ${child} allowed_parent WHERE allowed_parent.resource_kind = ${targetKind} AND allowed_parent.resource_id = all_tuple.subject_id))`;
}

export function buildTupleThroughAllSql(options: {
  readonly candidateBranches: readonly string[];
  readonly allowedParentChecks: readonly string[];
  readonly relationName: string;
  readonly namespace: string;
  readonly literal: LiteralFn;
}): string {
  const relation = options.literal(options.relationName);
  return `SELECT DISTINCT candidate.resource_kind, candidate.resource_id
    FROM (${options.candidateBranches.join(" UNION ")}) candidate
    WHERE NOT EXISTS (
      SELECT 1
      FROM ${TUPLES} all_tuple
      WHERE all_tuple.namespace = ${options.namespace}
        AND all_tuple.resource_kind = candidate.resource_kind
        AND all_tuple.resource_id = candidate.resource_id
        AND all_tuple.relation = ${relation}
        AND all_tuple.subject_is_wildcard = false
        AND all_tuple.subject_relation = ''
        AND ${notExpired("all_tuple")}
        AND NOT (${options.allowedParentChecks.join(" OR ")})
    )`;
}
