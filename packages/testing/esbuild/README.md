# `@dads-framework/testing-esbuild`

A standalone Node.js bundling runner: it drives the `esbuild` you pass in,
prunes the root `package.json` and `package-lock.json` down to the bundle's
runtime dependencies, and runs post-build safety checks on the output.

## Try it

Use Node.js 22 or newer with `esbuild` installed in the workspace.

```sh
npm install --save-dev @dads-framework/testing-esbuild esbuild
```

```js
// scripts/bundle-api.mjs
import * as esbuild from "esbuild";
import { bundleNodeApp } from "@dads-framework/testing-esbuild";

const result = await bundleNodeApp({
  esbuild,
  workspaceRoot: process.cwd(),
  target: {
    name: "api",
    entry: "apps/api/src/main.ts",
    outputPath: "dist/apps/api",
    outputFileName: "main.js",
    tsconfig: "apps/api/tsconfig.app.json",
    generatePackageJson: true,
    checks: [{ kind: "forbid-substring", substring: "devOnlyHelper", label: "dev helper" }],
  },
});
console.log(result.outfile, result.runtimeDeps);
```

Run it with `node scripts/bundle-api.mjs`.

`result.outfile` names the bundle, and `result.runtimeDeps` lists the packages
the bundle still imports at run time (empty unless `generatePackageJson` is set). With `generatePackageJson`, a pruned
`package.json` and `package-lock.json` sit beside it, ready for a Docker
`npm ci`.

## Use it

- `bundleNodeApp({ esbuild, workspaceRoot, target })` builds one target and
  runs `target.checks`. With `generatePackageJson` it also collects the
  runtime dependencies and writes the pruned manifests; with `writeMetafile`
  it writes `meta.json` beside the bundle.
- `collectRuntimeDependencies({ metafile, rootPackageJson, external, extraRuntimeDeps })`
  reads an esbuild metafile and returns the declared root dependencies the
  bundle imports.
- `buildPrunedManifests({ packageName, runtimeDeps, rootPackageJson, rootLockfile })`
  returns a `package.json` and a lockfileVersion-3 `package-lock.json` holding
  only those dependencies and their transitive closure.
- `runBundleSafetyChecks(targetName, outfile, checks)` applies
  `forbid-pattern`, `forbid-substring`, and `boot-no-error-substring` checks.
- `packageNameFromSpecifier(specifier)` maps an import specifier to its package
  name, or `undefined` for relative and built-in specifiers.

## What it refuses to do

- No bundled esbuild. The caller passes the `esbuild` module, so the version
  that builds the app is the one the workspace pinned.
- No silent unsafe bundle. A failed safety check throws and names the target
  and the check, rather than leaving a bundle that boots with a forbidden
  import or prints an error at startup.

## Contract

`bundleNodeApp` resolves to `{ outfile, runtimeDeps }`. It rejects when the
esbuild build fails, when the root `package.json` or `package-lock.json` is
not a JSON object, when a runtime dependency has no lockfile entry, or when any
safety check fails.
