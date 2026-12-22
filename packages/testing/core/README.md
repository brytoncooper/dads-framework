# Dads Testing

`@dads-framework/testing` decides which of your declared verification tasks a
change actually requires, and runs them.

## What Dad does for you

Dad will not rerun the whole workspace because one file moved, and he will not
skip your test to save four seconds. Every skip he takes, he can prove; when
the proof runs out he widens out loud, with a reason and a line number.

## Try it

Thirty seconds, in any npm, pnpm, or Yarn workspace on Node.js 22 or newer
with Git:

```sh
npm install --save-dev @dads-framework/testing
npx dad-test explain           # zero-config: infers workspace & prints RUN/SKIP with reasons
npx dad-test run               # runs only what the change requires
# Optional: run `npx dad-test init --discover` when you want a checked-in dads.testing.json for overrides
```

`run` ends with three lines you can paste into a pull request:

```text
Ran 3/12 tasks · Skipped 9 (proven)
Widening: none (100% proven skips)
Next: dad-test explain --why <task> · dad-test hotspots · dad-test run --verify-shadow
```

When a task was widened, the second line names the culprit instead, with
`path:line:col`, so you know which import to fix. Pass `--weights` with
recorded `durationMs` per project and the first line adds `Saved ~Xm` for
the projects it skipped outright; without recorded durations it claims no
time saved at all.

> **Drop Nx in 2 minutes.** Install `@dads-framework/testing-nx` and run
> `npx dad-test-nx run --base origin/main --targets test` to plan and run your
> existing Nx targets in place, with no manifest to write. When you are ready
> to leave Nx, `npx dad-test-import-nx . --sha "$(git rev-parse HEAD)"`
> converts a clean, committed Nx workspace's `nx:run-commands` targets into a
> standalone `dads.testing.json`. The
> [Nx adapter and import guide](../nx/README.md) covers both.

The npm install is for the public release and includes the
[matching native runtime](#native-packages). From a source checkout, run the
following at its root instead of installing:

```sh
npm ci
npm run build
cargo build -p dad-test
export DADS_TEST_NATIVE_BINARY="$PWD/target/debug/dad-test"
export PATH="$PWD/node_modules/.bin:$PATH"
```

## Three commands to trust it

### Why did this run? `dad-test explain --why`

Every decision has a reason you can read, ending in a fix you can apply:

```text
$ npx dad-test explain --why core:test
why core:test: RUN (graph-uncertainty-project-fallback, widened=yes)
  chain: changed packages/core/src/loader.ts:12:4 -> issue nonliteral-dynamic-import -> core:test (widened 1 task)
  fix: add "packages/core/src/loader.ts": ["packages/core"] to workspace.dynamicImportScopes in dads.testing.json (or run npx dad-test diagnose --fix)
```

### What widens the most? `dad-test hotspots`

The files and barrel re-exports with the biggest blast radius, before any
change touches them:

```text
$ npx dad-test hotspots --limit 1
hotspots: 1 file (1 barrel) across 6 projects (limit 1, min-projects >= 1)
  PROJECTS  FILES  IMPORTERS  BARREL  PROJECT  PATH
         6    214         31  yes     shared   packages/shared/src/index.ts
```

### Safe to cut over? `dad-test run --verify-shadow`

Prove zero false skips against your existing CI before cutting over. The
shadow pass re-runs every proven skip uncached, after the real run, and says
whether any of them would have failed:

```text
$ npx dad-test run --verify-shadow
Shadow verify: 9/9 proven skips re-ran clean · 0 escaped · 0 undeclared reads · reduction 75.0%
Verdict: zero false skips — safe to cut over.
```

Add `--fail-on-shadow-escape` to make an escape fail the build.

## Full example

This example writes a two-project manifest by hand, so you can see what
`init --discover` would otherwise generate. Run it in an empty directory; from
a source checkout, skip its `npm install` line.

```sh
npm init -y
npm install --save-dev @dads-framework/testing
git init -q
printf 'node_modules/\n' > .gitignore
mkdir -p api web

cat > dads.testing.json <<'JSON'
{
  "schemaVersion": 1,
  "workspace": { "root": ".", "fullFallback": { "taskIds": ["api:test", "web:test"] } },
  "projects": [
    { "id": "api", "root": "api", "fallbackDependencies": [] },
    { "id": "web", "root": "web", "fallbackDependencies": [] }
  ],
  "tasks": [
    {
      "id": "api:test",
      "project": "api",
      "kind": "test",
      "execution": { "executable": "node", "args": ["--version"], "cwd": "api" },
      "dependsOn": [],
      "impact": { "mode": "project" }
    },
    {
      "id": "web:test",
      "project": "web",
      "kind": "test",
      "execution": { "executable": "node", "args": ["--version"], "cwd": "web" },
      "dependsOn": [],
      "impact": { "mode": "project" }
    }
  ]
}
JSON

printf 'export const port = 3000;\n' > api/config.js
printf 'export const title = "Home";\n' > web/config.js
git add .
git -c user.name="Dads Example" -c user.email="example@example.invalid" commit -qm baseline

printf 'export const port = 3001;\n' > api/config.js
PATH="$PWD/node_modules/.bin:$PATH"
dad-test explain
result=$(dad-test run --json)
printf '%s\n' "$result" | node -p 'JSON.parse(require("node:fs").readFileSync(0, "utf8")).result.run.exitCode'
```

The explanation reports `RUN api:test` and `SKIP web:test`. The run executes
the API task's sample command and prints a run exit code of `0`. To generate
a starting manifest from an existing npm, pnpm, or Yarn workspace, start with
`dad-test init` and review `dads.testing.init-report.json`.

In a checked-in workspace, keep `dads.testing.json` at the workspace root.
The repository's [testing manifest fixture](../../../fixtures/testing/dads.testing.json)
does this in `fixtures/testing/` and makes its test task depend on typecheck.

## Commands

`plan`, `run`, and `explain` share the same selection flags: `--manifest`
(path to `dads.testing.json`), `--base` and `--head` (Git refs; passing Git's
empty tree SHA as `--base` resolves directly to `all` scope without dumping
every tracked file), `--all`, `--only` (runs only explicitly named `--task`,
`--project`, `--target`, or `--kind` items plus their `dependsOn` with no Git
diff or graph widening; cannot be combined with `--all`, `--base`, or `--head`),
and `--task` (repeatable, one task id each; cannot be combined with `--all`).
`plan` and `run` additionally take `--kind` (repeatable or comma-separated:
`test`, `typecheck`, `lint`, `build`, `custom`), `--target` (repeatable or
comma-separated task target names such as `lint` or `test:integration`),
`--project` (repeatable or comma-separated project ids), `--exclude`
(repeatable or comma-separated project ids to omit), `--shard`
(`<index>/<total>`, 1-based deterministic project-grouped Longest-Processing-Time
partition across runnable tasks; emits `shard` metadata in `plan --json`),
`--weights` (path to a JSON weight file in either flat `{ "project-or-task": 1234 }`
or nested `{ "projects": { "proj": { "durationMs": 1234 } } }` form), `--jobs`,
`--enforce-declared-reads` (enables the runtime workspace file-read guard on
Node/Vitest test tasks and unlocks Option 3 caching for tasks with dynamic `fs`
reads), `--no-enforce-declared-reads` (overrides `workspace.enforceDeclaredReads`
in `dads.testing.json` for a zero-overhead local run), and `--report` (with an
optional path). `run` also accepts `--plan-file <path>`
to reuse the JSON output of `dad-test plan --json` (envelope or raw `PlanResult`)
with post-plan filters and `--shard` without re-running Git diff or Oxc graph
analysis on every CI shard. `--json` works on every command and is the contract;
the human line format is not.

`dad-test plan` selects tasks and reports one decision per task without
executing anything. With `--report [path]` it also writes the analysis report
described under [Contract](#contract). When `package-lock.json` (and optionally
root `package.json` dependency blocks) changes against `--base`, `dad-test`
diffs the npm lockfile packages map, closes changed packages upward through
lockfile dependency edges, fails closed on parse errors, non-dependency
manifest edits, or global toolchain packages (`typescript`, `vitest`, `eslint`,
`@types/*`, etc.), and seeds only workspace modules that import an impacted
package. Similarly, when a `tsconfig*.json` file changes against `--base` and only `compilerOptions.paths` changed (parsing JSONC
comments and trailing commas), `dad-test` lifts whole-workspace widening for that
file and seeds only modules whose imports match an added, modified, or removed
alias (plus their reverse-reachable dependents), failing closed on parse errors,
missing base files, catch-all `*` edits, or any change outside
`compilerOptions.paths`. When only `workspace.boundaries` changes in
`dads.testing.json`, `dad-test` avoids full-workspace fallback and selects only
boundary-checking tasks (and tasks that explicitly read or declare the manifest).
Inside a nested Git subdirectory workspace (such as `v2/`), Git paths are
resolved relative to the workspace root and paths outside the root are ignored
by default (set `workspace.ignoreOutsideRoot: false` to widen on them instead).
Workspace dependencies installed via `"file:..."` in `package.json` resolve as
real graph edges rather than triggering `unresolved-import-after-delete`.

`dad-test run` selects the same way and then executes the selected tasks as a
dependency-aware DAG, four workers at a time by default; `--jobs` sets a
different positive limit. Independent tasks keep going after another task
fails; dependents of a failed or blocked prerequisite are blocked. Without `--json`,
`run` ends with the three-line summary shown under [Try it](#try-it): ran and
proven-skipped counts (plus cached, failed, and blocked when nonzero), the top
widening issue with its `path:line:col`, and the next commands to reach for.
The summary adds `Saved ~Xm` only when `--weights` is a nested file with
recorded `durationMs`, and only for projects whose every task was skipped;
flat weights are relative shard weights, never durations. Passing `--stream` (enabled automatically in non-`--json` human mode, which
streams live `START` / `CACHED` / `PASS` / `FAIL` lines plus failing output to
`stderr` and prints a concise summary instead of a raw JSON dump) streams live
task progress to `stderr` while keeping `stdout` clean for the JSON envelope. By default every selected task executes
fresh. Passing `--cache` opts into content-hashed passing receipts (`dads-testing-receipt-v6`)
persisted under Git metadata (memoized per run and computed in parallel across
workers). Each task's key slices the manifest to that task's own declaration and
relevant workspace settings (ignoring `workspace.boundaries` for non-boundary
tasks), scopes `tsconfig.paths` to aliases referenced by its module closure, and
scopes `package-lock.json` to its transitive imported packages plus the global
toolchain, falling back fail-closed to whole-file bytes whenever closure cannot
be proven. For `fileNarrowing` tasks, passing receipts are also checked and
recorded per test file so unchanged files hit cache while only changed files
re-run (`counts.cachedFiles`); failing runs and runs with undeclared reads never
write receipts. `--no-cache` forces fresh execution. Passing `--cache-dir <path>`
(or setting `DAD_TEST_CACHE_DIR`, with `--cache-dir` taking precedence over
`DAD_TEST_CACHE_DIR` and supporting `~` expansion plus relative or absolute
paths) redirects the local disk receipt store to a shared directory so multiple
Git worktrees and parallel local agents reuse passing receipts atomically with
workspace-relative cache keys. Passing `--remote-cache <url>`
(or setting `DADS_TESTING_REMOTE_CACHE_URL`, with optional
`DADS_TESTING_REMOTE_CACHE_TOKEN`) adds a fail-closed L2 remote receipt store
(`file://`, `http://`, `https://`, or `s3://bucket/prefix`, using a per-run S3
`list-objects-v2` pre-index plus background concurrent uploads) shared across
workers. Default local `run` injects no runtime preload hook (zero overhead);
passing `--enforce-declared-reads` (or setting
`workspace.enforceDeclaredReads: true` in `dads.testing.json`, overridable via
`--no-enforce-declared-reads`) preloads a lightweight V8 file-read guard on
Node/Vitest test tasks that fails any task reading undeclared workspace files,
never caches its receipt, and lists every missing path with its callsite and
remediation in one run. Passing `--verify-shadow` executes every task skipped as
`skip-proven-unaffected` in a fresh uncached shadow pass and emits a structured
trust receipt (`skipped`, `verifiedSkipped`, `escapedFailures`,
`undeclaredReads`, `reductionRatio`), printed without `--json` as a counts
line and a cut-over verdict; add `--fail-on-shadow-escape` to exit
non-zero if any skipped task fails.

`dad-test audit` executes test tasks with the runtime file-read guard in
non-failing audit mode (uncached, disabling cross-project Vitest batching for
exact per-task attribution), taking `--fix`, `--dry-run`, `--no-per-file`, `--target`, `--fail-on-findings`,
`--project` (repeatable or comma-separated), `--task` (repeatable or
comma-separated), `--jobs`, `--manifest`, and `--json`. By default, for
tasks with `fileNarrowing`, it proves per-file narrowed allowlists using a
two-pass intersection + equivalence-class confirmation pass so sibling static
imports cannot mask narrowed undeclared reads (pass `--no-per-file` for
whole-task union mode). It aggregates undeclared workspace reads
per task, collapses three or more undeclared sibling files in the same directory
into `<dir>/**`, and with `--fix` (without `--dry-run`) patches either static
`tasks[].impact.paths` or `workspace.discover.taskOverrides`, validates the
updated manifest via `dad-test plan`, and writes `dads.testing.json` atomically.

`dad-test doctor` statically verifies workspace setup and runner parity
without executing test suites, taking `--manifest`,
`--max-workspace-uncertainties` (default `0`), and `--json`. It checks five
invariants: (1) every project whose `vitest.config.*` splits on `VITEST_TIER`
or `dadsVitestTier()` defines a `test:integration` or `test:e2e` target,
(2) every Vitest task's `fileNarrowing` agrees with its project and
`vitest-files` batch `vitest.config.*`, (3) every test file inside a
test-owning project is claimed by at least one test task, (4) no two narrowed
test tasks in the same project overlap on the same file, and (5) whole-workspace
graph uncertainties do not exceed the configured threshold, and warns without
failing about any unresolved import in a `vitest.config.*` file. It exits `0` when
clean and `1` otherwise with actionable fix lines.

`dad-test expand` expands a declarative `workspace.discover` manifest into its
exact canonical `dads.testing.json` IR without running graph analysis or
executing tasks, taking `--manifest`, `--out` (optional output file path), and
`--json`.

`dad-test check-boundaries` enforces module-boundary rules natively in Rust
using the parallel Oxc workspace graph, taking `--manifest`, `--base`,
`--head`, `--config` (path to a standalone boundaries JSON file overriding
`workspace.boundaries`), and `--json`. Without `--base`, it checks every
project module in the workspace; with `--base <ref>` (and optional
`--head <ref>`), it checks only files changed in that Git range while still
detecting cross-project cycles against the full workspace graph. It exits `0`
when zero violations are found and `1` otherwise, emitting structured
violations (`file`, `line`, `column`, `sourceProject`, `targetProject`,
`specifier`, `rule`, `message`).

`dad-test explain` prints the same selection in readable lines, taking
`--manifest`, `--base`, `--head`, `--all`, `--only`, `--task`, `--why <taskId>`
(plans the real Git diff without forcing `--task` and prints a focused 3-line
causal chain plus a one-line fix for `<taskId>`), `--explain-cache-key` (prints
each task's 11-component `ReceiptKeyBreakdown` alongside its plan decision), and
`--json`:

```
explain: N of M tasks selected, K skipped, W widened detail=engine|derived
scope: <scope facts>
full-fallback: yes|no
  forced-by <issue>
RUN|SKIP <id> project=<p> reason=<code> confidence=<c> widened=yes|no
  because <plain words>
  file <selected test path>
  changed <path>
  export <symbol> <path>
  import <path>:line:col from <path> [symbols]
  prerequisite-of <id>
  direct-task-input <id>
  issue <code> <path:line:col> <message>
  fallback-dependency <project>
info <code> <message>
```

`forced-by` lines appear only when the fallback is full. `detail=engine` means
every cause came from the plan the native engine returned; `detail=derived`
means that engine predates structured causes, so `explain` reconstructs what
each reason code implies from the plan and the manifest instead.

`dad-test cache-diff` compares a task's content-addressed receipt key breakdown
between `--base <sha>` and `--head <sha>` (or the working tree when `--head` is
omitted), taking `--task <taskId>`, `--manifest`, and `--json`. It evaluates
commits in throwaway checkouts that never touch your working tree, index, or
refs, and prints the exact component(s) and entries that changed (`manifestSlice`,
`tsconfigOptions`, `tsconfigPaths`, `lockfilePackages`, `sourceFiles`,
`impactFiles`, `extraFiles`, `selectedFiles`, `taskCommand`, `env`, `runtime`).

`dad-test diagnose` inspects the workspace's dependency graph and manifest
without requiring a Git diff, taking `--manifest`, `--fix` (applies safe
deterministic `workspace.ignorePaths`, `workspace.pureFactories`, and scoped
`workspace.dynamicImportScopes` updates to `dads.testing.json` after validating
with `dad-test plan`), `--dry-run` (previews `--fix` edits without modifying
disk), `--json`, and optional CI ratchet flags `--max-workspace-uncertainties <n>`,
`--fail-on-workspace-uncertainties` (shorthand for `--max-workspace-uncertainties 0`),
and `--max-unowned-files <n>` (exiting `1` with offending file/line/remediation
details when exceeded). In an Nx
workspace without a `dads.testing.json`, `dad-test diagnose` detects `nx.json`
and refuses, pointing at `dad-test-nx diagnose` from
`@dads-framework/testing-nx`. It prints a read-only coupling and precision X-ray: summary totals
(modules, projects, tasks, test files, uncertainties, and effective-today vs.
potential leaf skip percentages), every workspace-wide uncertainty uncapped
(`workspaceUncertainties`), ranked widening culprits (`path:line:col
[code] -> widens N tasks / M test files`), top module coupling hotspots
separating runtime test reach from `import type` reach (`path -> reaches M
runtime test files (P%) across K projects`), and fallback traps (unowned
tracked directories and uncovered non-code files inside reachability projects,
excluding intentional root policy files). Each finding carries a safety-tiered
`remediation` (`safe`, `verify-before-changing`, or
`keep-widened-unless-verified`) with an action, a soundness guardrail caution,
and a verification step so narrowing never hides real regressions.

`dad-test hotspots` traverses the workspace's Oxc import graph without requiring
a Git diff to rank the highest-blast-radius source files, barrel re-export hubs,
and projects, taking `--manifest`, `--limit <n>` (default `25`),
`--min-projects <n>` (default `1`), `--barrels-only`, and `--json`. For each
source file it reports reverse-reachable `affectedProjects`, `affectedFiles`,
`directImporters`, `isBarrel`, and owning `project`, sorted descending by
`(affectedProjects, affectedFiles, directImporters)` with alphabetical path
tie-breaking, alongside top projects ranked by reverse-reachable dependent
project count.

`dad-test init` refuses Nx workspaces and writes an unsuccessful coverage report
instead of treating a few root scripts as the repository's entire task inventory.
Use `dad-test-nx diagnose`, `dad-test-nx plan`, and `dad-test-nx run` for those
repositories. The [Nx adapter and import guide](../nx/README.md) covers both CLIs
and the `@dads-framework/testing-nx` API.

`dad-test init` writes `dads.testing.json` at the workspace root, taking
`--discover` (generates a compact declarative `workspace.discover` manifest for
npm, pnpm, yarn, or Nx `project.json` workspaces with auto-detected
`pureFactories`, root Vitest `setupFiles`, SQL `migrationRoots`, and safe
`ignorePaths`), `--manifest`, `--force`, and `--json`. It detects the package manager — npm,
yarn, or pnpm — from the lockfile. Workspace patterns come from
`pnpm-workspace.yaml`'s `packages` list of strings; other top-level keys in
that file are ignored and reported, and anything else refuses with a
`file:line` pointing at the problem. Absent that file, patterns come from
`package.json`'s `workspaces` field; absent that, a single-package Dads
application with `dads.project.json` and Vitest gets per-domain projects plus
file-level Vitest narrowing, and any other single-package repository is treated
as one project. Recognized `test` and `typecheck` scripts become `reachability`
tasks (runtime edges for `test`, full runtime plus `import type` edges for
`typecheck`, so comment-only edits skip both); `lint` and `build` scripts become
`project` tasks; `test` depends on `typecheck`; and `fallbackDependencies` come
from workspace dependencies and `tsconfig` references. `init` refuses to
overwrite an existing manifest without `--force`, and a workspace with zero
recognized scripts still gets a report before `init` refuses.

Toolbox's `dad test plan|run|explain|init` is a passthrough to the commands
above. Toolbox's own `dad init` (scaffolds an application) and `dad explain
<path>` (names which package owns a path) are unrelated commands.

## The manifest

```json
{
  "schemaVersion": 1,
  "workspace": { "root": ".", "fullFallback": { "taskIds": ["api:test"] } },
  "projects": [{ "id": "api", "root": "apps/api", "fallbackDependencies": [] }],
  "tasks": [
    {
      "id": "api:test",
      "project": "api",
      "kind": "test",
      "execution": { "executable": "npm", "args": ["test"], "cwd": "apps/api" },
      "dependsOn": [],
      "impact": { "mode": "reachability" }
    }
  ]
}
```

All fields are strict. Paths must stay within the workspace. Project and task
ids are unique, all references must resolve, task cycles are rejected, and
`workspace.fullFallback.taskIds` must list every task exactly once. Ordinary tasks are an executable plus arguments (with optional `env` key-value
pairs passed to the process and hashed into receipts); an explicit `shell: true`
runs `executable` and `args` through the platform shell for shell recipes.
Tasks that accept multiple paths in one invocation (such as `oxlint` or
`eslint`) may declare `execution.batch` (`maxSize`, optional `groupKey`,
optional `sharedArgs`, and optional `mode`: `"args"` or `"vitest-files"`):
in default `"args"` mode, the scheduler groups ready uncached tasks with
matching command signatures into one process, caches each task's individual
receipt on exit `0`, and automatically falls back to individual execution if a
multi-task batch fails so only the failing task fails. In `"vitest-files"` mode
(opt-in via `execution.batch.mode: "vitest-files"` or `autoVitestBatching: true`
on a `workspace.discover` target template), the scheduler batches ready,
cacheable (`cache !== false`) Vitest tasks that have narrowed file lists and
identical `groupKey`, `executable`, shared `args`, and `env` into a single
`vitest run --reporter=default --reporter=json --outputFile=<tmp>` invocation
from their shared `cwd` (or workspace root), attributes pass/fail status and
duration per task from Vitest's JSON report, caches only tasks whose files all
passed, and fails closed if Vitest crashes without a valid report. A
`reachability` test task may also declare `execution.fileNarrowing` (`suffixes`,
optional `excludeSuffixes`, and optional `setupFiles`) so that an un-widened run
appends only the reached test files to `execution.args` and skips the task when
zero matching test files are reached.

Large monorepos may declare `workspace.discover` (`projectFiles` globs,
optional `excludeRoots`, `namedImpacts`, `targetTemplates` with `{project}` /
`{projectRoot}` placeholders, `dependsOnIfExists`, `autoVitestNarrowing` to
inspect each project's `vitest.config.*` for static `setupFiles` while ensuring
`vitest run`, and `autoVitestBatching` to opt narrowed Vitest templates into
`"vitest-files"` batching), and `taskOverrides` so `dads.testing.json` stays compact and
never drifts when projects are added.
`workspace.discover` expands losslessly into the exact canonical `projects`,
`tasks`, and `workspace.fullFallback.taskIds` IR in memory before validation
and planning, preserving every `fileNarrowing` and graph-soundness guarantee.
Inspect the expanded canonical form anytime with `dad-test expand --json`. Workspaces with SQL
migrations may declare `workspace.sql` (`migrationRoots`, `objects`, `edges`,
and optional `snapshotPatterns`) alongside per-task `sqlImpact`
(`isMigrationRunner`, `tables`, or `hasUnmappedSql`) so table-scoped DDL runs
migration runners plus only affected database domains via bidirectional FK
closure while global/unrecognized DDL widens safely to all database tasks.
Workspaces may also declare `workspace.nonCodeSuffixes` (for example `[".md"]`)
so documentation-only edits do not widen JavaScript/TypeScript reachability,
`workspace.pureFactories` (for example `["z.*", "pgTable", "createContext", "React.memo", "React.forwardRef"]`)
to opt known side-effect-free top-level factory calls (whose arguments are also pure)
out of module-evaluation propagation alongside standard `/*#__PURE__*/` / `/*@__PURE__*/`
annotations and unshadowed pure built-ins (`Object.freeze`, `Symbol`, `new RegExp`, `new Set`, `new Map`),
`workspace.dynamicImportScopes` (a map from module path to allowed directory
prefixes, such as `{ "scripts/load-rules.mjs": ["scripts/rules"] }`) to bound a
deliberate directory-scanning loader (such as a plugin or rule loader) to the
workspace directories it actually reads instead of widening to every change in
the repository, and `workspace.boundaries` (`depConstraints` with `sourceTag`,
`onlyDependOnLibsWithTags`, `notDependOnLibsWithTags`, `bannedExternalImports`,
and `allowedExternalImports`; `allow`; `allowCircularSelfDependency`;
`enforceBuildableLibDependency`; `checkNestedImports`;
`banTransitiveDependencies`; `ignorePaths`; and `excludeProjects`) for native
`dad-test check-boundaries` enforcement mirroring `@dads-framework/testing-eslint`,
and `workspace.enforceDeclaredReads` (`boolean`, default `false`) to enable
runtime workspace file-read enforcement by default (overridable per invocation
with `--no-enforce-declared-reads`), and `workspace.ignoreOutsideRoot`
(`boolean`, default `true` inside nested Git workspaces) to control whether
changes outside a nested workspace root are ignored or trigger fallback.
Projects may also carry optional `tags` alongside `project.json` metadata.

Optional `fileNarrowing`, `workspace.dynamicImportScopes`, and `workspace.sql` /
`sqlImpact` shape (`objects` is an array of `"schema.table"` strings; `edges` is
an array of `{ from, to }` foreign-key pairs):

```json
{
  "workspace": {
    "root": ".",
    "fullFallback": { "taskIds": ["billing:test", "db:migrate-test"] },
    "nonCodeSuffixes": [".md"],
    "dynamicImportScopes": { "scripts/load-rules.mjs": ["scripts/rules"] },
    "sql": {
      "migrationRoots": ["db/migrations"],
      "objects": ["public.accounts", "public.invoices"],
      "edges": [{ "from": "public.invoices", "to": "public.accounts" }],
      "snapshotPatterns": [{ "prefix": "db/snapshots/", "suffix": ".sql", "schema": "public" }]
    }
  },
  "tasks": [
    {
      "id": "billing:test",
      "project": "billing",
      "kind": "test",
      "execution": {
        "executable": "npx",
        "args": ["vitest", "run"],
        "fileNarrowing": {
          "suffixes": [".test.ts"],
          "excludeSuffixes": [".integration.test.ts"],
          "setupFiles": ["vitest.setup.ts"]
        }
      },
      "dependsOn": [],
      "impact": { "mode": "reachability", "paths": ["vitest.config.ts"] },
      "sqlImpact": { "tables": ["public.invoices"] }
    },
    {
      "id": "db:migrate-test",
      "project": "db",
      "kind": "test",
      "execution": { "executable": "npm", "args": ["run", "test:migrations"] },
      "dependsOn": [],
      "impact": { "mode": "reachability" },
      "sqlImpact": { "isMigrationRunner": true }
    }
  ]
}
```

## How selection works

- Without refs, scope is `HEAD` plus staged, unstaged, deleted, renamed, and
  untracked working-tree paths.
- `--base` compares that base with the working tree; `--base --head` compares
  two commits; `--all` selects the complete fallback with no Git comparison.
- An unknown changed path selects the complete fallback.
- A direct task input selects that task's prerequisite closure.
- A task with `impact.mode` `always` runs in every plan.
- Otherwise selection is reachability from persisted graph-analysis state
  built from the Oxc symbol graph. Oxc sits behind a language-neutral frontend
  boundary, so other language frontends can contribute the same facts without
  changing the planner. This state is analysis state, never a result cache.
- That state is keyed to the current head and the resolved comparison base,
  because it carries the changed-export evidence that base implies; alternating
  between two bases re-analyzes rather than reusing.
- That graph is analyzed only when the manifest declares at least one
  `reachability` task; a manifest whose tasks are all `always`, `changed-files`,
  or `project` reaches the same plan without it, so the workspace is not parsed,
  the persisted state is not read or rewritten, and the plan says so with a
  `graph-analysis-unneeded` issue.
- If a graph fact is unavailable or untrusted for an owned path, Dads widens
  from that project through the unified project dependency graph (its declared
  `fallbackDependencies` union resolved cross-project imports). Unowned paths
  and unowned graph uncertainty select the complete workspace fallback.
- The only skip decision is `skip-proven-unaffected`.
- A project rooted at `.` owns every path in the workspace.

## What it refuses to do

- The core API and `dad-test` run without Nx. The Nx adapter uses the target
  workspace’s local Nx installation.
- No implicit test-result cache: every `run` executes its selected tasks fresh
  unless the caller explicitly passes `--cache` (which only reuses a verified
  passing receipt when the entire content-hashed input closure matches, and
  `--no-cache` always overrides it).
- No daemon, no network service, no telemetry.
- No skip it cannot prove.
- `DADS_TEST_NATIVE_BINARY` is for local development only. When it is set it
  replaces the platform package: it is read before any package lookup, it must
  point at an existing executable, and the resolution records
  `DADS_TEST_NATIVE_BINARY` as the source of that path. An explicit
  `nativeBinary` option is read before the variable.

## Contract

The plan JSON carries `scope`, `tasks`, and `issues`. A task has `id`,
`decision`, `reason`, `confidence`, and `widened`, plus an optional `project`
that owns it, optional `reachedFiles`, `selectedFiles`, `certainFiles`, and `widenedFiles`
lists for narrowed test selection (allowing per-file widening so an uncertainty
in one domain widens only the test files that reach it), optional `cacheInputs`
(`cacheable`, `projectRoots`, `impactPaths`, `extraFiles`, `moduleClosure`) and
`fileCacheInputs` (per-file cache input closures for `fileNarrowing` tasks)
carrying the planner's receipt input closures for `run` and `--plan-file`, optional `readGuardAllowlist` (`allowedProjectRoots`,
`allowedImpactPaths`, `allowedExtraFiles`, `allowedAncestorDirs`) carrying the
planner's workspace read-guard allowlist for runnable guarded test tasks when
read enforcement is active so `--plan-file` runs without re-parsing the
dependency graph, and an optional `causes` list naming every reason it was
selected: a direct task input, a prerequisite of another selected task, a
changed path, a changed export, a reached import (with its location, the
module it was imported from, and the symbols), a plan issue, or a fallback
dependency. An issue has `code` and `message`, and may carry `severity`,
`scope`, `path`, `line`, `column`, and `project`. A cause of kind `issue`
holds an `index` into `issues` as emitted, so a reader that reorders or
filters issues must resolve that reference against the original order. Every
one of these fields is optional for one reason: a missing field means the
engine that produced the plan is older than this facade, not that the fact
does not hold.

A run reports each selected task as `executed`, `failed`, `blocked`, or
`not-applicable`. Executed tasks may include `durationMs`, captured `stdout`
and `stderr` (each with `text` and `truncated`), an `error` explanation, and
optional `undeclaredReads` (`path`, optional `location`, optional `api`) when
the runtime read guard observes workspace reads outside declared inputs.

`--report [path]` writes the report; `--json` embeds the same object under
`result.report`. It carries totals by reason and confidence; the fallback's
full/`forced-by` state, issue counts by code and severity, and the widening
issues with their locations; a `projectClosure` comparing the manifest's
transitive `fallbackDependencies` closure of changed projects against what was
actually selected, including a `reductionRatio` expressing the Dads selection
as a fraction of what an Nx-style project closure would have run; the
`execution` results; and `receipts`. These numbers are descriptive: they say
how much narrower the selection was and why it widened, not whether it was
correct. Judging correctness needs an oracle — a known-required task set —
and that comparison is out of scope for the report.

`init` writes `dads.testing.init-report.json` beside the manifest, recording
workspace facts, each package's tasks and skips, inferences, unsupported
constructs, the manifest's checksum, and the validation method: `native` when
a binary was available, otherwise `structural`, or `none`.

The package also exposes `planTesting(request)`, `runTesting(request)`,
`cacheDiffTesting(request)`, `diagnoseTesting(request)`, `doctorTesting(request)`,
`expandTestingManifest(request)`, `nativePackageNameForPlatform()`,
`resolveNativeTestingBinary()`, and the `defaultTestingManifestFileName` constant (`dads.testing.json`). Each
operation makes one JSON request to the native `dad-test` process and accepts
either `manifestPath` (an on-disk manifest) or an inline `manifest` object
(used by zero-config CLI mode so nothing is written to disk; combining both is
refused). One
subpath export ships with the CLI because `dad-test` narrowing depends on it:

- `@dads-framework/testing/vitest`: `dadsTsconfigPaths()` Vite/Vitest plugin and `dadsVitestTier()` (`DADS_DEFAULT_INTEGRATION_PATTERNS`, `DADS_TEST_EXPLICIT_FILES_ENV`) so Vitest honors `DADS_TEST_EXPLICIT_FILES=1` on narrowed runs and shares one canonical unit/integration tier split with `dad-test`.

Companion workflows are separate packages, installed only when you need them:

- [`@dads-framework/testing-nx`](../nx/README.md): live Nx adapter,
  `dad-test-nx plan|run|diagnose|eject`, and `dad-test-import-nx`.
- [`@dads-framework/testing-dst`](../dst/README.md): deterministic simulation
  testing (seeded PRNG, simulated `Clock`, UUIDv7, shrinking invariant runner,
  and fault-injecting adapters).
- [`@dads-framework/testing-esbuild`](../esbuild/README.md): standalone Node.js `esbuild` runner
  (`bundleNodeApp`), metafile runtime-dependency collector
  (`collectRuntimeDependencies`), lockfileVersion-3 pruner for Docker
  (`buildPrunedManifests`), and post-build `runBundleSafetyChecks`.
- [`@dads-framework/testing-eslint`](../eslint/README.md): drop-in zero-Nx ESLint flat-config plugin
  (`enforceModuleBoundariesPlugin`, `createEnforceModuleBoundariesRule`,
  `loadWorkspaceBoundaryIndex`) enforcing cross-project relative import bans,
  tag `depConstraints`, `bannedExternalImports`, `banTransitiveDependencies`,
  `enforceBuildableLibDependency`, and project dependency cycles.
- [`@dads-framework/path-aliases`](../path-aliases/README.md): the tsconfig
  alias resolver behind `dadsTsconfigPaths()`, installed with this package.

## Native packages

The public npm release ships platform executables as separate optional packages
for macOS arm64/x64, Linux glibc/musl arm64/x64, and Windows x64. npm selects the
dependency matching the host platform and architecture, and the facade uses its
executable. Lightweight CI planning jobs that run before `npm ci` can fetch
only the ~15 MB platform binary directly from npm without installing
`node_modules` (see `scripts/testing/fetch-native-binary.mjs` or unpack
`@dads-framework/testing-native-<platform>` via `npm pack` and point
`DADS_TEST_NATIVE_BINARY` at `package/bin/dad-test`).

Inside this repository those packages are deliberately not npm workspaces:
each declares `os` and `cpu`, and npm refuses to install a workspace whose
platform does not match the host. As plain optional dependencies, `npm ci`
links the package for the current platform and skips the rest. For local
development, build the native CLI with `cargo build -p dad-test` from
the repository root and set `DADS_TEST_NATIVE_BINARY` to the resulting
`target/debug/dad-test` executable (`dad-test.exe` on Windows).

## Daddy issues this prevents

Two failures wear the same face: the suite that reruns everything because
nobody could say what changed, and the suite that skips your test because
somebody once said "that's unrelated" and never wrote down why. Here
uncertainty always widens, and it always leaves a note.
