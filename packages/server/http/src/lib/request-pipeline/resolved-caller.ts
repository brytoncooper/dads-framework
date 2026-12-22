import type { ResolvedSubject } from "@dads-framework/access/runtime";

import type { Audience } from "../audience.js";

/**
 * A staff member signed in as the resolved subject. The subject stays the
 * user, so access is decided exactly as it would be for them; this says who is
 * really at the keyboard.
 */
export type SubjectImpersonation = {
  /** The staff member's own user id. */
  readonly actorUserId: string;
  /** The impersonation's id, 1 to 255 characters. */
  readonly impersonationId: string;
  /** Why the staff member signed in as the user, up to 512 characters. */
  readonly reason?: string;
};

/**
 * What `SubjectResolver.resolveWithMethod` may report about a caller. A fact
 * the resolver leaves out is treated as absent: no impersonation, no audience.
 */
export type ResolvedCaller = ResolvedSubject & {
  readonly impersonation?: SubjectImpersonation;
  /** The audiences this caller is in, matched against a route's `audience`. */
  readonly audiences?: readonly Audience[];
};
