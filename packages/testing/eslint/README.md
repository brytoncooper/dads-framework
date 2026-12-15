# `@dads-framework/testing-eslint`

A zero-Nx ESLint flat-config plugin that enforces workspace module boundaries:
cross-project relative imports, tag `depConstraints`, banned external imports,
transitive dependencies, buildable-library dependencies, and project cycles.

## Try it

Use Node.js 22 or newer and ESLint 9 or newer in a workspace with a
`tsconfig.base.json` and `project.json` files that carry `tags`.

```sh
npm install --save-dev @dads-framework/testing-eslint
```

```js
// eslint.config.js
import { enforceModuleBoundariesPlugin } from "@dads-framework/testing-eslint";

export default [
  {
    files: ["**/*.ts"],
    plugins: { dads: enforceModuleBoundariesPlugin },
    rules: {
      "dads/enforce-module-boundaries": [
        "error",
        {
          depConstraints: [{ sourceTag: "scope:web", onlyDependOnLibsWithTags: ["scope:web", "scope:shared"] }],
        },
      ],
    },
  },
];
```

Run `npx eslint .`: an import from a `scope:web` project into a project
without one of the allowed tags is reported on the import line.

## Use it

- `enforceModuleBoundariesPlugin` exposes `rules["enforce-module-boundaries"]`
  for flat configs.
- `createEnforceModuleBoundariesRule(index?)` builds the rule over a supplied
  `WorkspaceBoundaryIndex`, which tests use to avoid reading the disk.
- `loadWorkspaceBoundaryIndex(root)` and `getCachedWorkspaceBoundaryIndex(root)`
  read `project.json` tags and buildability, `tsconfig.base.json` /
  `tsconfig.paths.json` aliases, and `package.json` manifests;
  `findBoundaryWorkspaceRoot(dir)` walks up to the workspace root.
- `extractBoundaryPackageName(specifier)` returns the package name an import
  specifier names.

Rule options are `depConstraints` (`sourceTag`, `onlyDependOnLibsWithTags`,
`notDependOnLibsWithTags`, `bannedExternalImports`), `allow`,
`enforceBuildableLibDependency`, and `banTransitiveDependencies`.
`dad-test check-boundaries` in `@dads-framework/testing` enforces the same
constraints natively from `dads.testing.json`.

## What it refuses to do

- No Nx runtime. The index reads workspace files directly, so the rule works
  in a repository that never installed Nx.
- No guessed ownership. A file outside the workspace root, or one no project
  owns, is left unchecked rather than assigned to a project it does not belong
  to.

## Contract

The rule reports through ESLint's `context.report` with a `messageId` per
violation kind. Rule options that are not an object fall back to an empty
configuration.
