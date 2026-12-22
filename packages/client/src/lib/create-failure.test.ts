import { describe, expect, it } from "vitest";

import { ApiError, NetworkError, UnauthorizedError, classifyCreateMutationFailure } from "../index.js";

function apiError(status: number, code = "REFUSED"): ApiError {
  return new ApiError(status, code, "Refused");
}

describe("classifyCreateMutationFailure", () => {
  it.each([400, 401, 403, 404, 409, 422, 499])("treats %i as a definitive refusal", (status) => {
    expect(classifyCreateMutationFailure(apiError(status))).toBe("rejected_4xx");
  });

  it("treats an expired session as a definitive refusal", () => {
    const error = new UnauthorizedError("UNAUTHENTICATED", "Expired");
    expect(classifyCreateMutationFailure(error)).toBe("rejected_4xx");
  });

  it("recognizes a write that is still finishing", () => {
    expect(classifyCreateMutationFailure(apiError(503, "SITE_WRITE_PENDING"))).toBe("still_finishing");
  });

  it.each([302, 399, 408, 429, 500, 502, 503, 504])("keeps the retry key after %i", (status) => {
    expect(classifyCreateMutationFailure(apiError(status))).toBe("retryable");
  });

  it("requires both the pending code and status 503", () => {
    expect(classifyCreateMutationFailure(apiError(500, "SITE_WRITE_PENDING"))).toBe("retryable");
  });

  it.each([new NetworkError(new TypeError("offline")), new Error("Request timed out"), "failed", null, undefined])(
    "keeps the retry key for a failure with no API response: %s",
    (error) => {
      expect(classifyCreateMutationFailure(error)).toBe("retryable");
    },
  );
});
