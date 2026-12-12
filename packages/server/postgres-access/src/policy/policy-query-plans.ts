import type {
  AuthorizationModelDefinition,
  NormalizedPermissionCheck,
  NormalizedResourceLookup,
} from "./policy-model.js";
import { BoundedTemplateCache } from "./bounded-template-cache.js";
import { compileLinearCheck } from "./compile-linear-check.js";
import {
  checkManyIdentities,
  checkManyInput,
  compileCheckManyForIdentities,
  compilePostgresCheck,
  compilePostgresLookup,
  type CheckManyInput,
  type CompiledAuthorizationQuery,
} from "./compile-postgres-policy.js";
import {
  compilePostgresFilter,
  type PostgresAccessFilter,
  type ValidatedPostgresFilterInput,
} from "./compile-filter.js";
import { buildPostgresResolveFilterPlan, type ResolvedFilterPlan } from "./resolve-filter.js";
import { sentinelString } from "./query-template.js";
import { compiledQueryAdapter, filterAdapter, resolvedFilterPlanAdapter } from "./query-template-adapters.js";

type PreparableQuery = CompiledAuthorizationQuery & { readonly canPrepare: boolean };
type PointSlots = { readonly subjectId: string; readonly resourceId: string };
type SubjectSlots = { readonly subjectId: string };

const pointSentinels = (label: "A" | "B"): PointSlots => ({
  subjectId: sentinelString(label, "subjectId"),
  resourceId: sentinelString(label, "resourceId"),
});
const subjectSentinels = (label: "A" | "B"): SubjectSlots => ({ subjectId: sentinelString(label, "subjectId") });
const batchSentinels = (): CheckManyInput => ({
  ordinals: [],
  subjectKinds: [],
  subjectIds: [],
  resourceKinds: [],
  resourceIds: [],
  permissions: [],
});

/**
 * Per compiled policy, memoized SQL templates for every runtime operation.
 * Each key lists every structural input of its compiler (namespace, types,
 * permission, batch identities, filter options); only resource and subject
 * IDs, and the batch input columns, vary per call and are always bound as
 * parameters into a fresh values array.
 */
export class PolicyQueryPlans {
  readonly #model: AuthorizationModelDefinition;
  readonly checks = new BoundedTemplateCache<PointSlots, PreparableQuery>(compiledQueryAdapter(), [
    pointSentinels("A"),
    pointSentinels("B"),
  ]);
  readonly linearChecks = new BoundedTemplateCache<PointSlots, CompiledAuthorizationQuery>(compiledQueryAdapter(), [
    pointSentinels("A"),
    pointSentinels("B"),
  ]);
  readonly batches = new BoundedTemplateCache<CheckManyInput, PreparableQuery>(compiledQueryAdapter(), [
    batchSentinels(),
    batchSentinels(),
  ]);
  readonly lookups = new BoundedTemplateCache<SubjectSlots, CompiledAuthorizationQuery>(compiledQueryAdapter(), [
    subjectSentinels("A"),
    subjectSentinels("B"),
  ]);
  readonly filters = new BoundedTemplateCache<SubjectSlots, PostgresAccessFilter>(filterAdapter, [
    subjectSentinels("A"),
    subjectSentinels("B"),
  ]);
  readonly resolvePlans = new BoundedTemplateCache<SubjectSlots, ResolvedFilterPlan>(resolvedFilterPlanAdapter, [
    subjectSentinels("A"),
    subjectSentinels("B"),
  ]);

  constructor(model: AuthorizationModelDefinition) {
    this.#model = model;
  }

  check(namespace: string, request: NormalizedPermissionCheck): PreparableQuery {
    const compiled = this.checks.resolve(pointKey(namespace, request), pointSlots(request), (slots) =>
      compilePostgresCheck(this.#model, namespace, withPointSlots(request, slots)),
    );
    if (compiled === undefined) throw new Error("Postgres check compilation produced no query");
    return compiled;
  }

  linearCheck(namespace: string, request: NormalizedPermissionCheck): CompiledAuthorizationQuery | undefined {
    return this.linearChecks.resolve(pointKey(namespace, request), pointSlots(request), (slots) =>
      compileLinearCheck(this.#model, namespace, withPointSlots(request, slots)),
    );
  }

  checkMany(namespace: string, requests: readonly NormalizedPermissionCheck[]): PreparableQuery {
    const identities = checkManyIdentities(requests);
    const compiled = this.batches.resolve(JSON.stringify([namespace, identities]), checkManyInput(requests), (input) =>
      compileCheckManyForIdentities(this.#model, namespace, identities, input),
    );
    if (compiled === undefined) throw new Error("Postgres batch check compilation produced no query");
    return compiled;
  }

  lookup(namespace: string, request: NormalizedResourceLookup): CompiledAuthorizationQuery {
    const compiled = this.lookups.resolve(lookupKey(namespace, request), { subjectId: request.subject.id }, (slots) =>
      compilePostgresLookup(this.#model, namespace, withSubjectSlot(request, slots)),
    );
    if (compiled === undefined) throw new Error("Postgres lookup compilation produced no query");
    return compiled;
  }

  filter(
    namespace: string,
    request: NormalizedResourceLookup,
    options: ValidatedPostgresFilterInput,
  ): PostgresAccessFilter {
    const key = filterKey(namespace, request, options);
    const compiled = this.filters.resolve(key, { subjectId: request.subject.id }, (slots) =>
      compilePostgresFilter(this.#model, namespace, withSubjectSlot(request, slots), options),
    );
    if (compiled === undefined) throw new Error("Postgres filter compilation produced no predicate");
    return compiled;
  }

  resolvePlan(
    namespace: string,
    request: NormalizedResourceLookup,
    options: ValidatedPostgresFilterInput,
  ): ResolvedFilterPlan | undefined {
    const key = filterKey(namespace, request, options);
    return this.resolvePlans.resolve(key, { subjectId: request.subject.id }, (slots) =>
      buildPostgresResolveFilterPlan(this.#model, namespace, withSubjectSlot(request, slots), options),
    );
  }
}

function pointKey(namespace: string, request: NormalizedPermissionCheck): string {
  return JSON.stringify([namespace, request.subject.type, request.resource.type, request.permission]);
}

function lookupKey(namespace: string, request: NormalizedResourceLookup): string {
  return JSON.stringify([namespace, request.subject.type, request.resourceType, request.permission]);
}

function filterKey(
  namespace: string,
  request: NormalizedResourceLookup,
  options: ValidatedPostgresFilterInput,
): string {
  const scopeColumns = options.scopeColumns === undefined ? null : Object.entries(options.scopeColumns);
  return JSON.stringify([
    namespace,
    request.subject.type,
    request.resourceType,
    request.permission,
    options.idColumn,
    options.paramOffset,
    scopeColumns,
  ]);
}

function pointSlots(request: NormalizedPermissionCheck): PointSlots {
  return { subjectId: request.subject.id, resourceId: request.resource.id };
}

function withPointSlots(request: NormalizedPermissionCheck, slots: PointSlots): NormalizedPermissionCheck {
  return {
    subject: { type: request.subject.type, id: slots.subjectId },
    resource: { type: request.resource.type, id: slots.resourceId },
    permission: request.permission,
  };
}

function withSubjectSlot(request: NormalizedResourceLookup, slots: SubjectSlots): NormalizedResourceLookup {
  return {
    subject: { type: request.subject.type, id: slots.subjectId },
    resourceType: request.resourceType,
    permission: request.permission,
  };
}
