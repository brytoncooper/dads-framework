import type { AuthorizationModelDefinition } from "./policy-model.js";
import { DemandPlan } from "./demand-plan.js";
import type { PermissionCyclePlan } from "./permission-cycles.js";
import { permissionPossibility } from "./permission-possibility.js";
import type { LazySqlParam, QueryBuilder } from "./policy-sql.js";

/** One batch identity routed to the shared plan, with the subject types of its rows. */
export type SharedBatchIdentity = {
  readonly resourceType: string;
  readonly permission: string;
  readonly subjectTypes: readonly string[];
};

const HITS = "linear_hits_0";

/**
 * One resource-first plan for every shared identity of a batch. The `input`
 * rows of each identity seed its permission node; every node, arrow hop, and
 * relation probe is compiled once and shared by all identities, actors, and
 * subject types in the statement. Branches no batch subject type can satisfy
 * are pruned before any parameter is bound.
 */
export function compileSharedBatch(
  model: AuthorizationModelDefinition,
  cycles: PermissionCyclePlan,
  builder: QueryBuilder,
  namespace: LazySqlParam,
  identities: readonly SharedBatchIdentity[],
): { readonly ctes: readonly string[]; readonly join: string; readonly decisions: ReadonlyMap<string, string> } {
  const plan = new DemandPlan({
    model,
    cycles,
    builder,
    namespace,
    literal: (value) => builder.literal(value),
    possible: permissionPossibility(
      model,
      identities.flatMap((identity) => identity.subjectTypes),
    ),
  });
  const decisions = new Map<string, string>();
  const hits: string[] = [];
  for (const { resourceType, permission } of identities) {
    const kind = builder.literal(resourceType);
    const name = builder.literal(permission);
    const branch = `i.resource_kind = ${kind} AND i.permission = ${name}`;
    const proven = plan.root(
      resourceType,
      permission,
      `SELECT subject_kind, subject_id, resource_id FROM input WHERE resource_kind = ${kind} AND permission = ${name}`,
    );
    if (proven === null) {
      decisions.set(JSON.stringify([resourceType, permission]), `WHEN ${branch} THEN false`);
      continue;
    }
    hits.push(
      `SELECT ${kind}::text AS resource_kind, ${name}::text AS permission, subject_kind, subject_id, resource_id FROM ${proven}`,
    );
    decisions.set(JSON.stringify([resourceType, permission]), `WHEN ${branch} THEN (${HITS}.resource_id IS NOT NULL)`);
  }
  if (hits.length === 0) return { ctes: [], join: "", decisions };
  return {
    ctes: [...plan.ctes(), `${HITS} AS MATERIALIZED (${hits.join(" UNION ")})`],
    join: `LEFT JOIN ${HITS} ON ${HITS}.resource_kind = i.resource_kind AND ${HITS}.permission = i.permission AND ${HITS}.subject_kind = i.subject_kind AND ${HITS}.subject_id = i.subject_id AND ${HITS}.resource_id = i.resource_id`,
    decisions,
  };
}
