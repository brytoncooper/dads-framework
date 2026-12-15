# `@dads-framework/path-aliases`

Resolves TypeScript `paths` aliases from one tsconfig, following its `extends`
chain, to files that exist, through a file system port that runs the same rules
over a disk or an in-memory map.

## Try it

Use Node.js 22 or newer.

```sh
npm install --save-dev @dads-framework/path-aliases
```

<!-- dads:check-example -->

```ts
import { createAliasResolver, nodeFileSystem } from "@dads-framework/path-aliases";

const resolve = createAliasResolver({ tsconfig: "tsconfig.base.json", fileSystem: nodeFileSystem });
console.log(resolve("@app/shared/strings"));
```

The resolver prints the absolute path of the file the alias names, or `null`
for a specifier it does not own. `dadsTsconfigPaths()` in
`@dads-framework/testing/vitest` is the Vite and Vitest adapter over this
resolver.

## Use it

- `createAliasResolver({ tsconfig, fileSystem })` builds a resolver once from
  one named tsconfig.
- `nodeFileSystem` reads the disk; `inMemoryFileSystem(files)` reads a map of
  absolute paths to text.
- `runAliasResolverConformance({ root, fileSystem })` runs the shared
  conformance cases against any `AliasFileSystem` factory and returns the
  findings; `aliasResolverConformanceLaws()` lists the laws it checks.

## What it refuses to do

- No partial alias support. An alias shape the resolver cannot honor exactly
  is refused while the resolver is built, not resolved less at run time.
- No vendor resolver. The rules live here, behind `AliasFileSystem`, so both
  providers are proven by the same conformance suite.

## Contract

`createAliasResolver` throws when the tsconfig chain cannot be read or declares
an unsupported alias. The returned `AliasResolver` takes a specifier and
returns an absolute file path or `null`.
