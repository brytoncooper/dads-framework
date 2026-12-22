import { forbidden } from "@dads-framework/core/errors";

import type { WhileImpersonating } from "../route/capabilities.js";
import { isWriteMethod } from "./logic/is-write-method.js";
import type { SubjectImpersonation } from "./resolved-caller.js";

/**
 * The one engine behind the `whileImpersonating` capability: a staff member
 * signed in as a user may read what the user can, but a route that changes the
 * user's own account or mints a long-lived credential refuses their writes.
 */

/** The stable error code a refused write answers with. */
export const IMPERSONATION_REFUSED = "IMPERSONATION_REFUSED";

/**
 * Throws `403 IMPERSONATION_REFUSED` when the request carries an
 * impersonation, the route refuses writes under one, and the method writes. A
 * 403 and not a 404: the caller is staff, and needs the reason.
 */
export function refuseWriteWhileImpersonating(input: {
  readonly impersonation: SubjectImpersonation | undefined;
  readonly method: string;
  readonly whileImpersonating: WhileImpersonating | undefined;
}): void {
  if (input.impersonation === undefined) return;
  if (input.whileImpersonating !== "refused") return;
  if (!isWriteMethod(input.method)) return;
  throw forbidden(IMPERSONATION_REFUSED, "Not available while signed in as another user");
}
