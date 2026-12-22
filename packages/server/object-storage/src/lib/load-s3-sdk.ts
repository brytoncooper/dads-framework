import type * as S3Sdk from "@aws-sdk/client-s3";
import type * as S3Presigner from "@aws-sdk/s3-request-presigner";

import { awsSdkLoadError } from "./optional-aws-sdk.js";

let sdk: Promise<typeof S3Sdk> | undefined;
let presigner: Promise<typeof S3Presigner> | undefined;

export function loadS3Sdk(): Promise<typeof S3Sdk> {
  sdk ??= importS3Sdk().catch((error: unknown) => {
    sdk = undefined;
    throw error;
  });
  return sdk;
}

export function loadS3Presigner(): Promise<typeof S3Presigner> {
  presigner ??= importS3Presigner().catch((error: unknown) => {
    presigner = undefined;
    throw error;
  });
  return presigner;
}

async function importS3Sdk(): Promise<typeof S3Sdk> {
  try {
    return await import("@aws-sdk/client-s3");
  } catch (error: unknown) {
    throw awsSdkLoadError(error, "@aws-sdk/client-s3", "S3 object storage");
  }
}

async function importS3Presigner(): Promise<typeof S3Presigner> {
  try {
    return await import("@aws-sdk/s3-request-presigner");
  } catch (error: unknown) {
    throw awsSdkLoadError(error, "@aws-sdk/s3-request-presigner", "S3 URL signing");
  }
}
