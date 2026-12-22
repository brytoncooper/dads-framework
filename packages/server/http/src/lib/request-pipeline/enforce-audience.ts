import { type AudienceRequirement, isInAudience } from "../audience.js";
import { HttpWiringError } from "../http-errors.js";
import type { RouteCapabilities } from "../route/capabilities.js";
import type { HttpRoute } from "../route/route-group.js";
import type { AccessDecision } from "./enforce-access.js";

/**
 * Turns an allow into a refusal when the caller is outside the route's
 * audience. Checked after access and only ever narrows it. The answer is the
 * same bare 404 as a failed permission check, so a caller outside the audience
 * cannot tell the route exists.
 */
export function enforceAudience(decision: AccessDecision, audience: AudienceRequirement | undefined): AccessDecision {
  if (decision.outcome !== "allow" || isInAudience(audience, decision.audiences)) return decision;
  return {
    outcome: "not-found",
    subject: decision.subject,
    authenticatedSubject: decision.authenticatedSubject,
    ...(decision.impersonation === undefined ? {} : { impersonation: decision.impersonation }),
  };
}

/** A public route resolves no caller, so an audience on one could only ever refuse everybody. */
export function assertAudienceHasCaller(definition: HttpRoute): void {
  if (definition.capabilities.audience === undefined || definition.access.kind !== "public") return;
  throw new HttpWiringError(
    `${definition.method} ${definition.path} declares an audience on a public route — an audience needs an access declaration that resolves a subject`,
  );
}

/** An audience is declared by a route or its group, never app-wide. */
export function assertNoAppAudience(capabilities: RouteCapabilities | undefined): void {
  if (capabilities?.audience !== undefined) {
    throw new HttpWiringError(
      "registerRoutes capabilities.audience is not allowed — an audience is declared by a route or its group, never app-wide",
    );
  }
}
