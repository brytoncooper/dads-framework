/**
 * The AWS SDKs are optional peers, loaded with a plain `import()` when first
 * needed. Keep each `import()` lexically inside a `try`: a bundler then
 * tolerates a peer that is not installed, and nothing here reads
 * `import.meta`, which a CommonJS bundle leaves empty.
 */
const MISSING_MODULE_CODES = new Set(["ERR_MODULE_NOT_FOUND", "MODULE_NOT_FOUND"]);

/**
 * The error to throw when loading `packageName` failed: an install hint when
 * that package itself is missing, otherwise `error` unchanged so a crash inside
 * an installed SDK is not disguised as a missing package.
 */
export function awsSdkLoadError(error: unknown, packageName: string, feature: string): unknown {
  if (!isMissingPackage(error, packageName)) return error;
  return new Error(
    `${feature} requires ${packageName}. Install it in the consuming application with npm install ${packageName}.`,
    { cause: error },
  );
}

function isMissingPackage(error: unknown, packageName: string): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    typeof error.code === "string" &&
    MISSING_MODULE_CODES.has(error.code) &&
    error.message.includes(`'${packageName}'`)
  );
}
