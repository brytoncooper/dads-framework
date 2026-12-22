import { describe, expect, it } from "vitest";

import { awsSdkLoadError } from "./optional-aws-sdk.js";

function moduleError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

describe("awsSdkLoadError", () => {
  it.each([
    ["ERR_MODULE_NOT_FOUND", "Cannot find package '@aws-sdk/client-s3' imported from /app/load-s3-sdk.js"],
    ["MODULE_NOT_FOUND", "Cannot find module '@aws-sdk/client-s3'\nRequire stack:\n- /app/bundle.cjs"],
  ])("answers an install hint for a missing package (%s)", (code, message) => {
    const cause = moduleError(code, message);
    const answered = awsSdkLoadError(cause, "@aws-sdk/client-s3", "S3 object storage");

    expect(answered).toMatchObject({
      message:
        "S3 object storage requires @aws-sdk/client-s3. Install it in the consuming application with npm install @aws-sdk/client-s3.",
      cause,
    });
  });

  it.each([
    moduleError("ERR_MODULE_NOT_FOUND", "Cannot find package '@smithy/core' imported from /app/client-s3/index.js"),
    new Error("the SDK crashed while loading"),
  ])("keeps any other failure as it was: %s", (error) => {
    expect(awsSdkLoadError(error, "@aws-sdk/client-s3", "S3 object storage")).toBe(error);
  });
});
