# @dads-framework/postgres — the Postgres pool and Drizzle handle

Open and close Postgres connections in application wiring so database adapters
can share one pool. This package owns the pool and the Drizzle instance (`createPostgresConnection`),
plus pool lifecycle/teardown, and the adapter helpers `isUniqueViolation` and
`loadPageAndTotal`/`sqlOffsetForPage`. Domain code never imports `drizzle-orm`
directly — it talks to the per-domain `<entity>-reader`/`<entity>-writer`
contracts whose `drizzle-` implementations live in each domain's `database/`
folder (docs/architecture/api-domains.md; exact surface in
docs/reference/database.md). `./testing` has Testcontainers helpers.

`connectPostgresClient(connectionString)` opens a dedicated client for operations
that hold session state, such as the migration runner's advisory lock. The
caller ends the client. `RehearsalPostgres.start()` from `./testing` starts an
isolated cluster for migration rehearsals that create databases and compare
cluster-wide state. Call the returned `stop()` when the rehearsal ends.

Each test file gets its own database on the shared test container. Stopping it
closes its pool, disables connections, and waits for its remaining backends to
terminate. The inaccessible database stays on disk until the shared-container
owner stops the container, bounding retention to that owner's lifetime and
avoiding the server-wide checkpoint required by `DROP DATABASE`. A file that
owns its own container closes its pool and stops that container.

For several isolated databases on one fixture server, call
`createPrivateDatabase(server.connectionString, {})` from `./testing` for each
database. Stop each database when its case ends and stop the fixture server
after the suite.

## Pool limits

`createPostgresConnection` bounds every query session, and `providePostgresDatabase` passes the same options through.

| Option                              | Default                         | What it bounds                                             |
| ----------------------------------- | ------------------------------- | ---------------------------------------------------------- |
| `maxConnections`                    | 10                              | Connections open at once                                   |
| `connectionTimeoutMillis`           | 10 000 ms                       | The wait for a free or new connection                      |
| `statementTimeoutMs`                | 25 000 ms                       | One statement, cancelled by Postgres                       |
| `idleInTransactionSessionTimeoutMs` | 60 000 ms                       | An idle open transaction, whose connection Postgres closes |
| `enableNestedCheckoutGuard`         | on unless `NODE_ENV=production` | A second checkout inside a transaction                     |

- Pass a larger `statementTimeoutMs` to a worker that runs long statements. `0` waits forever for a connection, and for the two session timeouts sends nothing, which leaves the server's own setting.
- The session timeouts are startup parameters. A connection pooler that refuses unknown ones needs both set to `0`.
- `?statement_timeout=` in the connection string beats the option, and a timeout named in `sessionSettings` beats the default. A timeout inside the connection string's `options` beats neither.
- `createAttributedPool` takes native pg configuration and adds no timeout.

With the guard on, a query on the outer handle or pool inside `drizzle.transaction()` fails with `NestedQueryPoolCheckoutError`. The same code deadlocks once every connection belongs to a transaction waiting for a second one. Pass `tx` down, or call `tx.transaction()` for a savepoint. The guard does not see a client held through a bare `pool.connect()`; there the connection timeout ends the wait.

## Advisory locks

`createPostgresLockPool(options, log)` opens a separate pool for session advisory locks, so lock holders never use up the connections their own work needs. It holds 10 connections and waits 5 000 ms for one unless `maxConnections` or `connectionTimeoutMillis` says otherwise. It sends no session timeout, because a lock session waits and sits idle by design. Close it when the application stops.

```ts
import { createPostgresLockPool } from "@dads-framework/postgres";

const locks = createPostgresLockPool({ connectionString, maxConnections: 4 }, console);
const session = await locks.pool.connect();
try {
  await session.query("SELECT pg_advisory_lock($1)", [lockKey]);
  await rebuildReport();
} finally {
  session.release(true); // Closing the session drops its locks, even after a failed query.
}
```

Type a parameter as `LockPool` to refuse a query pool there. A test fake satisfies it by declaring `[LOCK_POOL_BRAND]: true`.

## Audit actor setting

With `auditActorSource`, every checkout writes the current actor to a session setting that the audit trigger reads. The name defaults to `DEFAULT_AUDIT_ACTOR_SETTING_NAME`, `dads.audit_actor`. Pass `auditActorSettingName` when the database's trigger reads another one:

```ts
createPostgresConnection(
  { schema, connectionString, auditActorSource: currentAuditActor, auditActorSettingName: "acme.audit_actor" },
  console,
);
```

The name must be two lowercase identifiers joined by a dot; any other throws. `createAttributedPool` and `stampClientWithActor` take it as their last argument, and `createTestPool` and `startTestPostgres` as an option. The triggers `@dads-framework/audit` installs read `dads.audit_actor`, and they refuse writes from a pool that stamps another name.

The value is the JSON `serializeAuditActor` produces. It includes `onBehalfOfUserId`, `supportSessionId`, and `impersonationId` when the actor has them, and omits each one it lacks.

## Column filters

`compileFilters(clauses, joinOperator, columnMap)` turns the clauses a `filterSpec` parsed into one Drizzle predicate, or `undefined` when there are none.

```ts
import { compileColumnClause, compileFilters } from "@dads-framework/postgres";
import { and, eq, sql } from "drizzle-orm";

const filters = compileFilters(orderFilters.parse(query.filters), query.joinOperator, {
  status: orders.status,
  quantity: orders.quantity,
  name: (clause) => compileColumnClause(sql`coalesce(${orders.name}, 'Untitled')`, clause),
});
const rows = await db
  .select()
  .from(orders)
  .where(and(eq(orders.tenantId, tenantId), filters));
```

- Always combine the result with the authorization predicate through `and`. An `or` join is parenthesized, so it cannot widen past it.
- The map needs an entry for every field of the spec: a column, or a function from the clause to a predicate. A clause whose field is not mapped throws.
- Values are bound parameters. `iLike` and `notILike` mean contains and does not contain, and `%`, `_`, and `\` in the value match literally. `escapeLikePattern` does the same for a pattern you write yourself.
- A `NULL` matches `isEmpty` and `notILike`, and no other operator. `matchesFilters` in `@dads-framework/core/contract` does not match a missing value with `notILike`. Empty text counts as empty for a text field.

## Versioned updates

Call `updateAtRowVersion(tx, table, input)` in the transaction that owns a save. The caller scopes `input.where` to one row. The helper advances the integer revision and returns an empty result when the predicate or expected revision did not match. See the [versioned update guide](../../../docs/architecture/stale-save.md).

## Schema-keyed integration tests

Nx integration suites using the shared database can opt in to table-granular
hashing with the `databaseSharedState` named input. Include each generated table
folder the suite can reach in its inputs, including tables owned by framework
packages. A suite that runs migrations itself or reads the migration journal
needs the `databaseMigrations` named input instead.

## Try it

In a Node.js 22+ project, install the package.

```sh
npm install @dads-framework/postgres
```

Set `DATABASE_URL` to the connection string for a running PostgreSQL database.

Save this as `example.mts` and run `node --experimental-strip-types example.mts`.

<!-- dads:check-example -->

```ts
import { connectPostgresClient } from "@dads-framework/postgres";

const databaseUrl = process.env["DATABASE_URL"];
if (!databaseUrl) throw new Error("Set DATABASE_URL");

const client = await connectPostgresClient(databaseUrl);
try {
  const result = await client.query<{ answer: number }>("SELECT 1 AS answer");
  console.log(result.rows[0]?.answer);
} finally {
  await client.end();
}
```

The script prints `1` and closes the connection.

In the generated app, `assembly/services.ts` opens the shared application
connection and closes it when the provider stops. [Starter service wiring](../../../apps/kit-workbench/assembly/services.ts)

## What it refuses to do

This package manages database connections. Applications provide connection configuration and own schema migrations.

## Drizzle integration

Use `@dads-framework/postgres/drizzle` for the native database handle and its
schema-generic query type. The query type follows the native factory result
and preserves the original default schema. The root still exports
`DrizzleHandle` for compatibility.

## Schema generation (`@dads-framework/postgres/schema-generate`)

Introspect a migrated PostgreSQL database (`introspectPostgresCatalog`, accepting
optional `schemas`, `excludeSchemas`, and `excludeTables` filters so custom
migration journal schemas stay excluded) and emit deterministic Drizzle table
modules (`generateDatabaseTableFiles`, `introspectAndGenerateTables`). Each
generated file opens with a header and a 16-hex SHA-256 table fingerprint
covering every column, constraint, index, and trigger—including retired columns
omitted from the rendered Drizzle table.

- `inferDefaultTableMetadata(table, outputDir)` derives a `camelCase` export
  symbol and `<outputDir>/<kebab-table>.tables.ts` path without requiring
  sidecar metadata files.
- Pass explicit `TableMetadata` entries (validated by `tableMetadataSchema`)
  when adding branded IDs (`brandType`/`brandImport`), typed JSONB payloads
  (`jsonType`/`jsonImport`), enum overrides, `onUpdateNow`, `relations`, or
  `retiredColumns`.
- `writeGeneratedTableFiles(files, outputRoot)` writes generated modules to
  disk and refuses paths that escape `outputRoot`.
- `checkGeneratedTableFiles(files, outputRoot)` compares generated output
  against disk and returns `{ ok, drifted, missing }` for CI drift checks.

## Live action run store (`@dads-framework/postgres/live-actions`)

Persist operational action runs in PostgreSQL:

- `liveActionRunsMigration` and `applyLiveActionRunsMigration(client)` create
  the `live_action_runs` table and lookup indexes idempotently.
- `liveActionRunsTable` exports the matching Drizzle `pgTable` definition.
- `createPostgresLiveActionRunStore(pool)` implements `LiveActionRunStore`
  (`recordStart`, `recordFinish`, `getById`, `listRecent`) with Zod validation
  at both input and database-row boundaries.

## Plugin service tokens

Import `databaseService` (`DrizzleHandle`) or `postgresPoolService` (`PgPool`)
in plugins that require PostgreSQL without binding to host startup code.
`providePostgresDatabase(options)` opens a managed connection with
`createPostgresConnection`, provides `databaseService`, and registers
`connection.close` on the plugin scope so the pool ends on shutdown.

## Connection contract

Plain and attributed pools provide the same checkout, release, and teardown
behavior. The Drizzle handle uses the same pool, and each transaction keeps
its writes isolated until commit. Both modes run the connection conformance
suite against live PostgreSQL.

The adapter's `dadsConformance` declaration points to one suite and the two
provider registrations that run it. Both use the same PostgreSQL server. The
native pool implements checkout directly and the attributed pool adds a
checkout stamp while preserving native behavior. This tests pool semantics
and does not imply portability to another database protocol.
