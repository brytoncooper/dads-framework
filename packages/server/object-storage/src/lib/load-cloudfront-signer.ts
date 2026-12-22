import type * as CloudFrontSigner from "@aws-sdk/cloudfront-signer";

import { awsSdkLoadError } from "./optional-aws-sdk.js";

export async function loadCloudFrontSigner(): Promise<typeof CloudFrontSigner> {
  try {
    return await import("@aws-sdk/cloudfront-signer");
  } catch (error: unknown) {
    throw awsSdkLoadError(error, "@aws-sdk/cloudfront-signer", "CloudFront download signing");
  }
}
