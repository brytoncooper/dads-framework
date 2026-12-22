import type { TestingManifest } from "./testing-manifest.js";

/** One named input of a receipt key component. */
export type TestingCacheKeyEntry = {
  readonly name: string;
  readonly digest: string;
  /** Present only for inputs short enough to read, such as an argument or a package version. */
  readonly value?: string;
};

/** One named part of a receipt key, with a SHA-256 digest over all of its entries. */
export type TestingCacheKeyComponent = {
  readonly digest: string;
  readonly entries: readonly TestingCacheKeyEntry[];
};

/** Everything a receipt key is hashed from: two keys differ exactly when a component digest does. */
export type TestingCacheKeyBreakdown = {
  readonly runtime: TestingCacheKeyComponent;
  readonly taskCommand: TestingCacheKeyComponent;
  readonly env: TestingCacheKeyComponent;
  readonly manifestSlice: TestingCacheKeyComponent;
  readonly tsconfigOptions: TestingCacheKeyComponent;
  readonly tsconfigPaths: TestingCacheKeyComponent;
  readonly lockfilePackages: TestingCacheKeyComponent;
  readonly sourceFiles: TestingCacheKeyComponent;
  readonly impactFiles: TestingCacheKeyComponent;
  readonly extraFiles: TestingCacheKeyComponent;
  readonly selectedFiles: TestingCacheKeyComponent;
};

/** The receipt key of one runnable task. `key` and `breakdown` are absent when it is not cacheable. */
export type TestingTaskCacheKey = {
  readonly taskId: string;
  readonly cacheable: boolean;
  readonly key?: string;
  readonly breakdown?: TestingCacheKeyBreakdown;
};

export type TestingCacheDiffRequest = {
  readonly workspaceRoot: string;
  readonly manifestPath?: string;
  /** Zero-config mode: an inline manifest used for both sides instead of a manifest file. */
  readonly manifest?: TestingManifest;
  readonly taskId: string;
  readonly base: string;
  /** Compares against the working tree when omitted. */
  readonly head?: string;
  /** An explicit native binary is intended for local development and test harnesses. */
  readonly nativeBinary?: string;
};

/** One compared state: a commit, or the working tree when `commit` is absent. */
export type TestingCacheDiffSide = {
  readonly reference?: string;
  readonly commit?: string;
  readonly cacheable: boolean;
  readonly key?: string;
};

export type TestingCacheDiffEntry = {
  readonly name: string;
  readonly change: "added" | "removed" | "changed" | "reordered";
  readonly baseDigest?: string;
  readonly headDigest?: string;
  readonly baseValue?: string;
  readonly headValue?: string;
};

export type TestingCacheDiffComponent = {
  readonly component: keyof TestingCacheKeyBreakdown;
  readonly baseDigest: string;
  readonly headDigest: string;
  readonly entries: readonly TestingCacheDiffEntry[];
};

export type TestingCacheDiffResult = {
  readonly schemaVersion: 1;
  readonly taskId: string;
  readonly base: TestingCacheDiffSide;
  readonly head: TestingCacheDiffSide;
  /** True only when both sides are cacheable and their keys are equal. */
  readonly identical: boolean;
  /** Only the components that differ, in the order the key hashes them. */
  readonly components: readonly TestingCacheDiffComponent[];
  readonly notes?: readonly string[];
};
