import { ApiError } from "./api-error.js";

/** What a caller may do with a create's retry key after the create failed. */
export type CreateSaveFailureKind = "rejected_4xx" | "still_finishing" | "retryable";

const SITE_WRITE_PENDING_CODE = "SITE_WRITE_PENDING";

/**
 * Classify a failed create for retry-key management without exposing transport
 * classes to feature code.
 *
 * `rejected_4xx` is a definitive refusal (any 4xx except `408` and `429`): the
 * inputs can be edited and the edited draft sent under a fresh idempotency key.
 * `still_finishing` is a `503` with code `SITE_WRITE_PENDING`, and `retryable`
 * is everything else, including transport failures. Both keep the same key, so
 * a retry cannot create a second record.
 */
export function classifyCreateMutationFailure(error: unknown): CreateSaveFailureKind {
  if (error instanceof ApiError) {
    if (error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429) {
      return "rejected_4xx";
    }
    if (error.status === 503 && error.code === SITE_WRITE_PENDING_CODE) {
      return "still_finishing";
    }
  }
  return "retryable";
}
