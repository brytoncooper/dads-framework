# API report: @dads-framework/testing-esbuild

Published: yes

Regenerate with `npm run api-report`.

Entry point: @dads-framework/testing-esbuild

```
- type BundleNodeResult: export type BundleNodeResult = { readonly outfile: string; readonly runtimeDeps: readonly string[]; };
- type BundleNodeTarget: export type BundleNodeTarget = { readonly name: string; readonly entry: string; readonly outputPath: string; readonly outputFileName: string; readonly tsconfig: string; readonly external?: readonly string[]; readonly extraRuntimeDeps?: readonly string[]; readonly generatePackageJson?: boolean; readonly writeMetafile?: boolean; readonly format?: "cjs" | "esm"; readonly sourcemap?: boolean; readonly define?: Readonly<Record<string, string>>; readonly extraEsbuildOptions?: Readonly<Record<string, unknown>>; readonly checks?: readonly BundleSafetyCheck[]; };
- type BundleSafetyCheck: export type BundleSafetyCheck = { readonly kind: "boot-no-error-substring"; readonly substring: string; readonly timeoutMs?: number; } | { readonly kind: "forbid-pattern"; readonly pattern: RegExp; readonly label: string; } | { readonly kind: "forbid-substring"; readonly substring: string; readonly label: string; };
- type EsbuildLike: export type EsbuildLike = { readonly build: (options: Readonly<Record<string, unknown>>) => Promise<{ readonly metafile?: EsbuildMetafile; }>; };
- type EsbuildMetafile: export type EsbuildMetafile = { readonly inputs?: Readonly<Record<string, EsbuildMetafileInput>>; };
- type EsbuildMetafileImport: export type EsbuildMetafileImport = { readonly path?: string; readonly original?: string; };
- type EsbuildMetafileInput: export type EsbuildMetafileInput = { readonly imports?: readonly EsbuildMetafileImport[]; };
- type LockfilePackageEntry: export type LockfilePackageEntry = Readonly<Record<string, unknown>>;
- type PrunedManifests: export type PrunedManifests = { readonly prunedPackageJson: Readonly<Record<string, unknown>>; readonly prunedPackageLock: Readonly<Record<string, unknown>>; };
- type RootLockfile: export type RootLockfile = { readonly lockfileVersion?: number; readonly packages?: Readonly<Record<string, LockfilePackageEntry>>; };
- type RootPackageJson: export type RootPackageJson = { readonly dependencies?: Readonly<Record<string, string>>; readonly packageManager?: string; };
- function buildPrunedManifests: export declare function buildPrunedManifests(input: { readonly packageName: string; readonly main?: string; readonly type?: "commonjs" | "module"; readonly runtimeDeps: readonly string[]; readonly rootPackageJson: RootPackageJson; readonly rootLockfile: RootLockfile; }): PrunedManifests;
- function bundleNodeApp: export declare function bundleNodeApp(input: { readonly esbuild: EsbuildLike; readonly workspaceRoot: string; readonly target: BundleNodeTarget; }): Promise<BundleNodeResult>;
- function collectRuntimeDependencies: export declare function collectRuntimeDependencies(input: { readonly external?: readonly string[]; readonly extraRuntimeDeps?: readonly string[]; readonly metafile: EsbuildMetafile; readonly rootPackageJson: RootPackageJson; }): readonly string[];
- function packageNameFromSpecifier: export declare function packageNameFromSpecifier(specifier: string): string | undefined;
- function runBundleSafetyChecks: export declare function runBundleSafetyChecks(targetName: string, outfile: string, checks: readonly BundleSafetyCheck[]): void;
```
