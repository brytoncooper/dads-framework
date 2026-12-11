import type { CompiledAccessPolicy } from "../compile-access-policy.js";
import type { CompiledAuthorizationState } from "../compiled-authorization-state.js";
import { requireConcreteSubject } from "../postgres-response.js";
import type { PostgresQuery, PostgresRow } from "../postgres-types.js";
import {
  resolvePostgresFilterTarget,
  validatePostgresFilterQuery,
  type PostgresAccessFilter,
  type PostgresFilterQuery,
} from "./compile-filter.js";
import { finalizePostgresResolvedFilter } from "./resolve-filter.js";

const FALSE_FILTER: PostgresAccessFilter = Object.freeze({
  sql: "FALSE",
  values: [],
});

function preparePostgresFilter(policy: CompiledAccessPolicy, query: PostgresFilterQuery) {
  requireConcreteSubject(query.subject);
  const target = resolvePostgresFilterTarget(query);
  const validated = validatePostgresFilterQuery({ ...query, resourceType: target.resourceType }, policy.model);
  const permission = policy.permissionName(target.resourceType, target.permission);
  if (permission === undefined) return undefined;
  return {
    validated,
    normalized: {
      subject: { type: query.subject.type, id: query.subject.id },
      permission,
      resourceType: target.resourceType,
    },
  };
}

export function runCompilePostgresFilter(
  compiled: CompiledAuthorizationState,
  namespace: string,
  query: PostgresFilterQuery,
): PostgresAccessFilter {
  const prepared = preparePostgresFilter(compiled.policy, query);
  if (prepared === undefined) return FALSE_FILTER;
  return compiled.plans.filter(namespace, prepared.normalized, prepared.validated);
}

/** Same steps as `resolvePostgresFilter`, with the plan and fallback served from templates. */
export async function runResolvePostgresFilter(
  compiled: CompiledAuthorizationState,
  namespace: string,
  query: PostgresFilterQuery,
  executePlan: (planQuery: PostgresQuery) => Promise<readonly PostgresRow[]>,
): Promise<PostgresAccessFilter> {
  const prepared = preparePostgresFilter(compiled.policy, query);
  if (prepared === undefined) return FALSE_FILTER;
  const { normalized, validated } = prepared;
  const plan = compiled.plans.resolvePlan(namespace, normalized, validated);
  if (plan === undefined) return compiled.plans.filter(namespace, normalized, validated);
  const rows = await executePlan(plan.query);
  return finalizePostgresResolvedFilter(plan, rows, validated.paramOffset);
}
