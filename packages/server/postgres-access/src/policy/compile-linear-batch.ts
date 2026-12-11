import type { AuthorizationModelDefinition } from "./policy-model.js";
import type { LazySqlParam, QueryBuilder } from "./policy-sql.js";
import { compileSharedPointRows } from "./compile-shared-point-check.js";

/**
 * Bounds statement growth: each subject type adds its own pruned plan, so a
 * branch with more distinct subject types than this compiles one unpruned plan.
 */
const MAX_PRUNED_SUBJECT_TYPES = 4;

type LinearBatchBranch = {
  readonly namespace: LazySqlParam;
  readonly resourceType: string;
  readonly permission: string;
  /** Distinct subject types of the input rows routed to this branch. */
  readonly subjectTypes: readonly string[];
  readonly index: number;
};

/** Evaluate a deep linear policy once for each actor in this batch branch. */
export function compileLinearBatchBranch(
  model: AuthorizationModelDefinition,
  builder: QueryBuilder,
  { namespace, resourceType, permission, subjectTypes, index }: LinearBatchBranch,
): { readonly hits: string; readonly join: string; readonly decision: string } {
  const resourceKind = builder.value(resourceType);
  const permissionName = builder.value(permission);
  const branch = `i.resource_kind = ${resourceKind} AND i.permission = ${permissionName}`;
  const hits = `linear_hits_${String(index)}`;
  // Each subject type gets its own plan pruned to what that type can reach;
  // its actors are routed to it by `subject_kind`, so the groups are disjoint.
  const groups: readonly (string | undefined)[] =
    subjectTypes.length <= MAX_PRUNED_SUBJECT_TYPES ? subjectTypes : [undefined];
  const selects = groups.map((subjectEntity) => {
    const actorFilter = subjectEntity === undefined ? "" : ` AND i.subject_kind = ${builder.value(subjectEntity)}`;
    const permitted = compileSharedPointRows(model, builder, {
      namespace,
      subjectKind: "actor.subject_kind",
      subjectId: "actor.subject_id",
      subjectEntity,
      resourceEntity: resourceType,
      permission,
    });
    return `SELECT DISTINCT actor.subject_kind, actor.subject_id, permitted.resource_id
      FROM (
        SELECT subject_kind, subject_id, array_agg(DISTINCT resource_id) AS resource_ids
        FROM input i WHERE ${branch}${actorFilter}
        GROUP BY subject_kind, subject_id
      ) AS actor
      CROSS JOIN LATERAL (${permitted}) AS permitted
      WHERE permitted.resource_kind = ${resourceKind}
        AND permitted.resource_id = ANY(actor.resource_ids)`;
  });
  return {
    hits: `${hits} AS MATERIALIZED (
      ${selects.join("\n      UNION ALL\n      ")}
    )`,
    join: `LEFT JOIN ${hits} ON ${branch} AND ${hits}.subject_kind = i.subject_kind AND ${hits}.subject_id = i.subject_id AND ${hits}.resource_id = i.resource_id`,
    decision: `WHEN ${branch} THEN (${hits}.resource_id IS NOT NULL)`,
  };
}
