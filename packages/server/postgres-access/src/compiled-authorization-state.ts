import { compileAccessPolicy, type CompiledAccessPolicy } from "./compile-access-policy.js";
import type { PostgresAccessOptions } from "./postgres-options.js";
import { PolicyQueryPlans } from "./policy/policy-query-plans.js";
import { SubjectLookupPlans } from "./policy/subject-lookup-plans.js";

/** The compiled policy and its query-template caches, shared by transaction-bound copies. */
export type CompiledAuthorizationState = {
  readonly policy: CompiledAccessPolicy;
  readonly plans: PolicyQueryPlans;
  readonly subjectLookups: SubjectLookupPlans;
};

const inherited = new WeakMap<PostgresAccessOptions, CompiledAuthorizationState>();

/**
 * Hands `state` to the authorization constructed next from exactly `options`.
 * Only `inTransaction` uses this, and it passes the parent's own `model` and
 * `columnRelations`, so the inherited compilation is the one a fresh
 * compilation would produce.
 */
export function inheritCompiledState(options: PostgresAccessOptions, state: CompiledAuthorizationState): void {
  inherited.set(options, state);
}

/** The inherited state for `options`, or a fresh compilation of its model. */
export function takeCompiledState(options: PostgresAccessOptions): CompiledAuthorizationState {
  const state = inherited.get(options);
  if (state !== undefined) {
    inherited.delete(options);
    return state;
  }
  const policy = compileAccessPolicy(options.model, options.columnRelations);
  return {
    policy,
    plans: new PolicyQueryPlans(policy.model),
    subjectLookups: new SubjectLookupPlans(policy.model),
  };
}
