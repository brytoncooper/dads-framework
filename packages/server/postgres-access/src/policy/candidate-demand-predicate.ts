import type { AuthorizationModelDefinition, CompiledPermissionExpression } from "./policy-model.js";
import { DemandPlan } from "./demand-plan.js";
import { analyzePermissionCycles } from "./permission-cycles.js";
import { permissionPossibility } from "./permission-possibility.js";
import type { LazySqlParam, QueryBuilder } from "./policy-sql.js";

export type CandidateDemandInput = {
  readonly model: AuthorizationModelDefinition;
  readonly builder: QueryBuilder;
  readonly namespace: LazySqlParam;
  readonly subject: { readonly entity: string; readonly kind: string; readonly id: string };
  readonly entity: string;
  /** The caller's candidate id column; the predicate is correlated to it. */
  readonly idColumn: string;
};

/**
 * A SQL Boolean deciding a permission (or one of its operands) for the single
 * candidate row in `idColumn`: a resource-first demand plan seeded with that
 * row and walked by primary key, never an actor-first set of every allowed id.
 */
export function candidateDemandPredicate(
  input: CandidateDemandInput,
  target: { readonly permission: string } | { readonly expression: CompiledPermissionExpression },
): string {
  const { model, builder } = input;
  const plan = new DemandPlan({
    model,
    cycles: analyzePermissionCycles(model),
    builder,
    namespace: input.namespace,
    literal: (value) => builder.literal(value),
    possible: permissionPossibility(model, [input.subject.entity]),
    // A statement-local unique tag keeps names distinct and the text deterministic.
    aliasPrefix: `${builder.throughAlias()}_`,
  });
  const seed = `SELECT ${input.subject.kind}::text AS subject_kind, ${input.subject.id}::text AS subject_id, (${input.idColumn})::text AS resource_id`;
  const proven =
    "permission" in target
      ? plan.root(input.entity, target.permission, seed)
      : plan.rootExpression(input.entity, target.expression, seed);
  if (proven === null) return "FALSE";
  // Recursion keywords apply to the whole WITH list, so the probe carries its own.
  return `EXISTS (WITH RECURSIVE ${plan.ctes().join(",\n")} SELECT 1 FROM ${proven})`;
}
