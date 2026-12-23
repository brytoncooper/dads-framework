import { z } from "zod";

import type { HttpErrorEnvelope } from "@dads-framework/core/errors/map-error-to-http-response";

// response-shape: the error envelope is rebuilt from its own documented fields.
const settledBodySchema = z.object({
  // response-shape: only documented diagnostic fields belong in the error body.
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
    requestId: z.string().optional(),
  }),
});

export type SettledErrorResponse = {
  readonly status: number;
  readonly body: z.output<typeof settledBodySchema>;
  readonly unexpected: boolean;
};

/**
 * The envelope as plain JSON data, or a throw when it is not serializable.
 *
 * `details` is whatever the error's author attached, so it can hold a getter
 * that throws, a cycle, or a `bigint`. Serializing it here, once, means the
 * masked answer is still available; the copy cannot fail when it is sent.
 */
export function settleErrorBody(body: HttpErrorEnvelope): SettledErrorResponse["body"] {
  return settledBodySchema.parse(JSON.parse(JSON.stringify(body)));
}
