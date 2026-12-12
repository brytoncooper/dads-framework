import { BoundedTemplateCache } from "./bounded-template-cache.js";
import type { CompiledAuthorizationQuery } from "./compile-postgres-policy.js";
import { compilePostgresSubjectLookup } from "./compile-subject-lookup.js";
import type { AuthorizationModelDefinition, NormalizedSubjectLookup } from "./policy-model.js";
import { sentinelString } from "./query-template.js";
import { compiledQueryAdapter } from "./query-template-adapters.js";

type ResourceSlots = { readonly resourceId: string };

const resourceSentinels = (label: "A" | "B"): ResourceSlots => ({ resourceId: sentinelString(label, "resourceId") });

/**
 * Memoized `lookupSubjects` SQL per compiled policy. The key holds every
 * structural input (namespace, resource type, permission, subject type); only
 * the resource ID varies per call and is bound into a fresh values array.
 */
export class SubjectLookupPlans {
  readonly #model: AuthorizationModelDefinition;
  readonly lookups = new BoundedTemplateCache<ResourceSlots, CompiledAuthorizationQuery>(compiledQueryAdapter(), [
    resourceSentinels("A"),
    resourceSentinels("B"),
  ]);

  constructor(model: AuthorizationModelDefinition) {
    this.#model = model;
  }

  lookup(namespace: string, request: NormalizedSubjectLookup): CompiledAuthorizationQuery {
    const key = JSON.stringify([namespace, request.resource.type, request.permission, request.subjectType]);
    const compiled = this.lookups.resolve(key, { resourceId: request.resource.id }, (slots) =>
      compilePostgresSubjectLookup(this.#model, namespace, {
        resource: { type: request.resource.type, id: slots.resourceId },
        permission: request.permission,
        subjectType: request.subjectType,
      }),
    );
    if (compiled === undefined) throw new Error("Postgres subject lookup compilation produced no query");
    return compiled;
  }
}
