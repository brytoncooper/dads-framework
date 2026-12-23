# @dads-framework/http — HTTP routes

Ship an endpoint with one declaration for the input schema, access policy,
handler, response, and generated OpenAPI. Define the route in its domain,
register it in the API, and test both allowed and denied requests. This
package owns the Fastify integration.

## Try it

In a Node.js 22+ project, install the packages.

```sh
npm install @dads-framework/http zod
```

Save this as `example.mts` and run `node --experimental-strip-types example.mts`.

<!-- dads:check-example -->

```ts
import { createHttpApp, getRoute, publicAccess, registerRoutes, routeGroup } from "@dads-framework/http";
import { z } from "zod";

const greeting = getRoute({
  path: "/greeting",
  summary: "Read a public greeting",
  access: publicAccess(),
  response: z.object({ message: z.string() }),
  handler: () => ({ message: "Hello" }),
});

const app = await createHttpApp({
  nodeEnv: "test",
  trustedOrigins: [],
  logger: false,
});
try {
  registerRoutes(app, {
    routes: routeGroup("Greetings", [greeting]),
    subjects: { resolve: () => Promise.resolve(null) },
    authorization: { check: () => Promise.resolve(false) },
  });
  const response = await app.inject({ method: "GET", url: "/greeting" });
  console.log(response.statusCode, response.body);
} finally {
  await app.close();
}
```

The injected request prints `200 {"data":{"message":"Hello"}}`. It runs
through the HTTP app without opening a port.

In the generated app, route declarations live with the owning domain.
`assembly/start-app.ts` registers them with identity and authorization.
[Notes routes](../../../apps/kit-workbench/domains/notes/server/routes.ts) · [Starter HTTP wiring](../../../apps/kit-workbench/assembly/start-app.ts)

## Define a route — the verb IS the function

```ts
import { permissionToken } from "@dads-framework/access";
import { getRoute, requires, fromParam } from "@dads-framework/http";
import { z } from "zod";

// In a real route this comes from the owning domain's contract lib.
const organizationSchema = z.object({ id: z.uuid(), name: z.string() });

export const getOrganization = getRoute({
  route: { method: "GET", template: "/organizations/:id" },
  summary: "Get an organization",
  access: requires(permissionToken("organizations/organization", "view"), fromParam("id")),
  params: z.object({ id: z.uuid() }),
  response: organizationSchema, // the DATA shape from the contract lib
  handler: ({ params }) => ({ id: params.id, name: "Example Organization" }),
});
```

One function per verb, each carrying its own compile rules:

| Verb                      | Rules the compiler enforces                                                                                                                                          |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `getRoute`                | A single read: no `body` key, no ARRAY responses (collections are `listRoute`); always 200                                                                           |
| `listRoute`               | THE collection verb: query must extend `paginationQuerySchema`, handler returns `{ items, total }`, the kit builds `{ data, meta }` — pagination is compile-enforced |
| `postRoute`               | 201 by default (`status: 200` for command-style posts)                                                                                                               |
| `postNoContentRoute`      | A guarded POST that reports and learns nothing back: no response schema, handler returns nothing, 204                                                                |
| `patchRoute` / `putRoute` | `body` is REQUIRED; no query/meta/status; always 200                                                                                                                 |
| `deleteRoute`             | THE no-content shape — no response schema, handler returns nothing, 204; optional request `body` when path params alone are not enough                               |

Handlers may be sync or async — the return type is `X | Promise<X>` and the
kit awaits either, so you only write `async` when you `await` inside (and
forgetting it there is a compile error, not a runtime bug).

A typed handler also receives `headers`: the request's headers, read-only,
under lowercase names. Values are unvalidated input, a string or a string
array, so parse one before you trust it. Raw, SSE and WebSocket handlers read
the same headers from `request.headers`.

### Mounting a standalone operation contract

Every verb helper also accepts `operation` from `@dads-framework/core/contract`
instead of repeating `path`/`route` and wire schemas inline. Each helper accepts
only its matching operation kind (`getRoute` → `getOperation`, `listRoute` →
`listOperation`, `postRoute` → `postOperation`, `patchRoute` → `patchOperation`,
`putRoute` → `putOperation`, `deleteRoute` → `deleteOperation`,
`postNoContentRoute` → `postNoContentOperation`), infers `params`, `query`,
`body`, `response`/`item`, `meta`, and `status` from the contract, and throws
`HttpWiringError` at runtime if a mismatched operation kind is passed.

```ts
import { getOperation } from "@dads-framework/core/contract";
import { getRoute, requireSession } from "@dads-framework/http";
import { z } from "zod";

const getNoteOp = getOperation({
  path: "/notes/:id",
  params: z.strictObject({ id: z.uuid() }),
  response: z.object({ id: z.uuid(), title: z.string() }),
});

export const getNote = getRoute({
  operation: getNoteOp,
  summary: "Get a note",
  access: requireSession(),
  handler: ({ params }) => ({ id: params.id, title: "Draft" }),
});
```

## Groups — the only door to registration

Verbs return **blueprints**; `registerRoutes` accepts only grouped routes,
so forgetting the group is a compile error:

```ts
export function createOrganizationsRoutes(deps: Deps): HttpRoute[] {
  return routeGroup("Organizations", [
    listRoute({ ... }),
    getRoute({ ... }),
  ]);
}
```

The tag is stamped once per group (it is not a route field). Groups compose
— a domain owning two tags returns `[...groupA, ...groupB]`.

## Capabilities — named fields, never middleware

Cross-cutting behavior is declared data resolved through a three-rung
ladder — **route field > group capabilities > app default**
(`registerRoutes({ capabilities })`) — so "what applies to this route" is
answerable by reading at most three named places. There are no middleware
arrays and never will be; true universals live in the kit pipeline itself.

```ts
routeGroup("Auth", { rateLimit: { perMinute: 30 } }, [
  postRoute({ ..., capabilities: { rateLimit: { perMinute: 5 } } }), // route wins
  getRoute({ ... }), // inherits the group's 30/min
]);
```

First shipped capability: `rateLimit` (per-caller fixed window, per
replica; 429 + `retry-after` once spent, budget consumed only AFTER access
so denied callers learn nothing). `machineCredential: "<name>"` (route or
group only; the app rung throws) makes the route resolve its caller only
through `registerRoutes({ machineCredentials })[name]` instead of sessions;
a missing resolver or a public route throws `HttpWiringError` at registration.
Capabilities grow by need — each lands with an engine and tests in the kit.

`whileImpersonating: "refused"` answers a POST, PUT, PATCH or DELETE with 403
`IMPERSONATION_REFUSED`, before its handler runs, while a staff member is
signed in as the user. Reads always run, and SSE and WebSocket routes count as
reads. Every rung accepts it; `"allowed"` exempts a route under a refusing group
or app, and unset everywhere means allowed.

`audience: "platform-staff"` (route or group only; the app rung throws) admits
only callers in that audience. Any string names an audience, and an array
admits a caller in any one of them. Everyone else gets the 404 a failed
permission check gives, and an anonymous caller gets 401. An audience narrows
`access` and never replaces it, so a public route that declares one throws
`HttpWiringError` at registration.

Both read what `SubjectResolver.resolveWithMethod` reports about the caller. A
resolver that implements only `resolve` reports neither fact, so nobody is
impersonated and nobody is in an audience.

```ts
import type { SubjectResolver } from "@dads-framework/http";

const subjects: SubjectResolver = {
  resolve: () => Promise.resolve(null),
  resolveWithMethod: () =>
    Promise.resolve({
      subject: { type: "user", id: "user-1" }, // access is decided as this user
      method: "session-cookie",
      impersonation: { actorUserId: "staff-9", impersonationId: "imp-42", reason: "Ticket 17" },
      audiences: ["platform-staff"],
    }),
};
```

During an impersonation the audit actor is the staff member, with
`onBehalfOfUserId`, `impersonationId` and `reason` filled in. An
`auditActorForSubject` mapper that sets `impersonationId` itself is left alone.

The kit does the rest: parses `params`/`query`/`body` (bad input → 400 with
field issues), runs your handler, parses the return through `response`
(drift → loud 500), and wraps it in the `{ data }` envelope. You never
touch statuses, envelopes, or serialization.

**The compiler is the reviewer.** These do not compile: a route without
`access`; a GET with a body; a PATCH without one; a `params` schema that
doesn't cover the path's `:params`; a handler return that doesn't satisfy
`response`; touching `subject` as non-null on a public route.

## The access vocabulary — all of it

| Constructor                                                                      | Meaning                                                                                      | Handler's `subject`  |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | -------------------- |
| `requires(token, fromParam("id"))`                                               | Relationship check on the resource; denied → **404** (existence never leaks), anon 401       | `SubjectRef`         |
| `… fromBody("organizationId")` / `fromQuery("workspaceId")` / `fromFixed("app")` | Same check; id from body field, query param, or a compile-time constant (singleton platform) | `SubjectRef`         |
| `requireSession()`                                                               | Authenticated caller; the mutation/query owns authorization (lists/creates)                  | `SubjectRef`         |
| `publicAccess()`                                                                 | Explicitly unauthenticated (health, auth)                                                    | `SubjectRef \| null` |

## Variants

- **Streams (SSE, downloads, multipart)**: `defineRawRoute({ ..., method, openapi,
handler: ({ request, reply }) => ... })` — the ONE escape hatch. Same
  `access` requirement and error envelope; no handler deadline (streams own
  their lifetime); its hand-written `openapi` operation lands in the
  artifact marked `x-raw-route: true`. The bar for using it: the kit can't
  express what you need AND growing the kit was considered first — never
  import `fastify` in a domain.

## Errors

Throw typed `DomainError`s from domain code (`notFound`, `conflict`,
`validation`, `forbidden` from `@dads-framework/core/errors`); the kit maps kinds to
statuses in one place. Kit-produced failures: request validation → 400,
response drift / wiring bugs → masked 500 (logged loud), handler past its
deadline → 503 `HANDLER_TIMEOUT`. Unknown errors are always masked — no
internals in bodies, correlation id included. So is an error that cannot be
read, because a getter or `Proxy` trap on it throws, and a typed error whose
`details` are not JSON-serializable.

Two Postgres errors answer 503, because the same request can succeed later. The
kit finds the SQLSTATE on the error or up to ten `cause` links below it. The
body carries a fixed message and the request id, never the driver's text, and
the error is still logged and reported.

| SQLSTATE | Raised when                                   | Code              |
| -------- | --------------------------------------------- | ----------------- |
| `57014`  | A statement timeout or cancel ended the query | `QUERY_TIMED_OUT` |
| `55P03`  | A lock was not available in time              | `RESOURCE_BUSY`   |

A typed error keeps its own answer even when one of these caused it.

## Process discipline (defaults you can raise, never disable)

`createHttpApp` sets: body limit 1 MiB, request/connection/keep-alive
timeouts, `trustProxy` as a hop count (`trustedProxyHops`, default 0 — never
trust-all XFF; CloudFront + ALB is 2 so `request.ip` is the viewer),
request-id correlation (inbound `x-request-id` honored, always
echoed), credential-redacting pino, CORS for trusted origins. Every typed
route runs under a hard handler deadline — a hung handler answers 503 and
frees its socket; its orphaned promise drains into the log.

Closing the app sends 1001 to every open WebSocket. An upgraded connection
still open after `webSocketCloseGraceMs` (default 2 seconds) is destroyed,
including one that was refused or is still in its handler, so a peer that never
hangs up cannot hold a deploy. `startHttpHost` accepts the same option.

Given a `requestLog` lookup and an `apiRelease` stamp, `createHttpApp` also
captures one `request_log` row per answer from an `onResponse` hook — routes,
404s, the 426 gate, 429s, error-handler responses, and protocol mounts alike.
Nothing per route: it is a pipeline universal, successful reads are skipped,
and capture can never change a response. What is stored, and for how long:
observability.

A record carries `onBehalfOfUserId`, `supportSessionId` and `impersonationId`
when the audit actor has them, and omits each one it does not. A sink decides
which fields it stores.

## Testing

```ts
import { buildTestApp, dataBodyOf } from "@dads-framework/http/testing";
import { FakeAuthorization } from "@dads-framework/access/testing";
import { routeGroup } from "@dads-framework/http";

const id = "ca498064-95f7-4334-8d66-12703cd044a9";
const authorization = new FakeAuthorization();
authorization.seed({
  resource: { type: "organizations/organization", id },
  subject: { type: "user", id: "u1" },
  relation: "view",
});

const app = await buildTestApp({
  routes: routeGroup("Organizations", [getOrganization]),
  authorization,
});
const res = await app.inject({
  method: "GET",
  url: `/organizations/${id}`,
  headers: { "x-test-subject": "u1" },
});
console.log(dataBodyOf(res, organizationSchema).id); // ca498064-95f7-4334-8d66-12703cd044a9
await app.close();
```

`buildTestApp` never opens a port (`listen` does not exist on it — pinned
by a type test). Default subject = `x-test-subject` header; default
authorization denies everything until you pass a seeded `FakeAuthorization`.
Parse bodies with `dataBodyOf`/`listBodyOf`/`errorBodyOf` (or `bodyOf` for
an arbitrary schema) — `res.json()` is `any` and defeats the type walls.

## Composing an HTTP host

`startHttpHost(options)` replaces manual Fastify wiring in API entrypoints. Pass `baseUrl`, `routes`, `subjects`, and `authorization` along with optional `mounts` (`HttpProtocolMount`), `health` (`HttpHostHealthOptions`), `telemetry` (`HttpHostTelemetry`), `apiPrefix` (default `"/api"`), and `onClose`. It builds the app via `createHttpApp`, registers protocol mounts and grouped routes (including `/health` and `/ready` when `health` is set), awaits `ready()`, and closes the Fastify instance (invoking `onClose`) before rethrowing if startup fails.

## Folder story

- `lib/route/` — authoring: one file per verb, `route-group`, `access`, `capabilities`, `define-raw-route`, `sse-route`, and `route-definition` (parse → handler → parse).
- `lib/create-http-app.ts` — builds the Fastify instance (logger, CORS, timeouts, request-id, trustedProxyHops).
- `lib/host/` — `startHttpHost` composes `createHttpApp`, protocol mounts, typed routes, optional health probes under `apiPrefix` (default `"/api"`), `onClose` cleanup, and startup rollback on failure.
- `lib/request-pipeline/` — `register-routes` (enforce → run under deadline → envelope), `enforce-access`, `enforce-audience`, `while-impersonating`, `with-deadline`, `error-handler`, `envelope`, `rate-limit`, `request-id`.
- `lib/openapi/` — the generated document. The kit knows how to convert a route table, never which domains exist: nothing here imports a domain contract lib (`@dads-framework/core/contract` is the kit's own vocabulary). The parity golden test that pins the generated document against the committed artifact needs real domain schemas, so it lives with the composition root that already knows them.
- `lib/request-log/` — the captured row: `request-record` (pure builder plus the header allowlist), `request-outcome` (what the pipeline learned and the response no longer shows), `capture-request-record` (the `onResponse` hook), `request-log-sink` (the seam `@dads-framework/audit` implements).
- `lib/audience.ts` — the audience tag routes and MCP tool sets share.
- `lib/http-errors.ts` — typed failures this library produces while running a route.
- `src/channels/` — auth-checked SSE channel fan-out (`createChannelFanOut`, `InProcessChannelFanOut`, `createChannelStreamRoutes`).
- `src/live-actions/` — audited operational actions (`defineLiveAction`, `LiveActionRegistry`, `redactActionInput`, `executeLiveAction`, `InMemoryLiveActionRunStore`, `createLiveActionRoutes`).
- `src/mcp-stdio/` — `serveMcpStdio`, the MCP tools over stdin and stdout.
- `src/testing/` — `buildTestApp`, `FakeChannelFanOut`, and typed inject-response helpers.

## Protocol mounts — someone else's wire spec

A surface that implements another party's protocol (Better Auth's
`/api/auth/*`, the remote MCP endpoint) is not a route: it is a fetch-style
handler mounted whole. Import the bridge from [`@dads-framework/http/protocol-mounts`](./src/protocol-mounts/README.md) in the API composition root.
`mountFetchHandler` is the one bridge for that — every content type arrives as
raw bytes, the request crosses to a WHATWG `Request` whose clones never share
a stream (`to-web-request.ts`, the Node 22 undici clone trap), and the
handler's `Response` is copied back status, headers and body. Register it with
a literal prefix so the `protocol-mount boundary` wall can read it; an
`extraSetCookies` hook appends cookies to one answer, which is how an
API can clear an authorization-consistency cookie on sign-out.

```ts
await app.register(mountFetchHandler(auth), { prefix: "/api/auth" });
```

## MCP tools over stdio

Import `serveMcpStdio` from `@dads-framework/http/mcp-stdio` to serve the tool
sets you pass to `createMcpEndpoint` to a local MCP client over stdin and
stdout. It opens no port and loads no HTTP server. The process has no bearer
token, so the entrypoint names the caller.

Save this as `example.mts` and run
`echo '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"greet","arguments":{"name":"Ada"}}}' | node --experimental-strip-types example.mts`.

```ts
import { defineMcpTool } from "@dads-framework/http";
import { serveMcpStdio } from "@dads-framework/http/mcp-stdio";
import { z } from "zod";

const greet = defineMcpTool({
  name: "greet",
  title: "Greet",
  description: "Greets someone by name.",
  inputSchema: z.object({ name: z.string() }),
  run: ({ name }) => Promise.resolve({ content: [{ type: "text", text: `Hello, ${name}` }] }),
});

await serveMcpStdio({
  toolSets: [{ scope: "greetings", tools: [greet] }],
  serverInfo: { name: "example", version: "1.0.0" },
  maxResultBytes: 100_000,
  caller: { subject: { type: "user", id: "user-1" } },
});
```

It prints `{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"Hello, Ada"}]}}`.

- Each message is one line of JSON. Stdout carries answers only, so send logs to stderr.
- Requests run one at a time in arrival order. A slow tool delays everything behind it, a `ping` included.
- A line that is not JSON, not JSON-RPC, a batch, or longer than `maxRequestBytes` (default 1 MiB) gets a JSON-RPC error, and the session continues.
- `scopes` defaults to every tool set's scope and is forwarded on `caller.scopes` to both `isToolSetOn` and tool handlers. Pass a shorter list to withhold tools.
- `input` and `output` default to `process.stdin` and `process.stdout`.
- The promise resolves when the client closes stdin or stops reading stdout, after the request in flight. It never exits the process, so close your database and other resources after it.

## Liveness and readiness

Use `createHealthRoutes(checks)` to expose separate checks for processes and
traffic routers. `/health` confirms the process responds. `/ready` evaluates
the application's readiness probes. Register the routes during API composition
and supply probes for dependencies required to serve traffic.

Save this as `example.mts` and run `node --experimental-strip-types example.mts`.

<!-- dads:check-example -->

```ts
import { createHealthRoutes } from "@dads-framework/http/health";
import { buildTestApp } from "@dads-framework/http/testing";

const app = await buildTestApp({
  routes: createHealthRoutes({
    pingDatabase: () => Promise.reject(new Error("Database unavailable")),
    pingCriticalServices: () => Promise.resolve(),
  }),
});
try {
  const live = await app.inject({ method: "GET", url: "/health" });
  const ready = await app.inject({ method: "GET", url: "/ready" });
  console.log(live.statusCode, ready.statusCode);
} finally {
  await app.close();
}
```

The simulated outage prints `200 503`. Liveness still succeeds. Replace
the example probes with your application’s dependency checks when
registering the routes in your HTTP app.

In the generated app, `assembly/start-app.ts` registers probes for the
database, job queue, and file store. [Starter health wiring](../../../apps/kit-workbench/assembly/start-app.ts)

## Compose authorization for lists

Use `requires`, `requiresVisible`, or `requiresScoped` from
`@dads-framework/http` with an access permission token. Pass the app's
`accessModel` as `registerRoutes`'s `accessModel` option for visibility and
scoped routes. Registration refuses an omitted model, a missing list resource
definition, or a `requiresVisible`/`requiresScoped` route with no `lookups`
port (both `startHttpHost` and `registerRoutes` default `lookups` to
`authorization` whenever it implements `lookupResources`). Record routes use
`requiresScoped` with scope bindings. Tests can pass the same model and a fake
lookup port to `buildTestApp`.

Set `currentTraceId` and `requestTrace` on `createHttpApp` to correlate request records and annotate the active request span. The observer receives the request ID and the audit actor kind.

## Feature state previews

When a host configures `featureState.preview`, the resolver receives the
preview ID, authenticated subject, effective subject, and feature-state
context. By default the context comes from a request header. The host verifies the effective identity and context before
returning a preview. Set `featureState.contextFromRequest` to derive context
from matched route parameters instead of the caller’s header. Preview responses
are private and non-cacheable. A resolver may return a `scopeKey` for its feature
evaluator to match against
the context being evaluated.

## Auth-checked SSE channel fan-out

Import `@dads-framework/http/channels` to stream scoped channel deltas over
Server-Sent Events without exposing unauthorized scopes or channels.

- `createChannelFanOut(options?)` builds an `InProcessChannelFanOut` that
  routes `ChannelEnvelope` deltas by `(scopeId, channel)`, isolates throwing or
  rejecting listeners, and removes empty buckets when the last subscriber
  disconnects.
- `createChannelStreamRoutes(options)` mounts an `sseRoute` behind
  `requireSession()` (default path `/channels/stream`, default query param
  `scopeId`). It validates the query with Zod (`400` on invalid input), checks
  `canAccessScope` before opening (`404` on denial so scope existence never
  leaks), drops channel names outside `allowedChannels`, and re-evaluates both
  `canAccessScope` and optional per-channel `channelAccess` checks before
  delivering each published event (and periodically when `recheckIntervalMs` is
  set), closing the stream and unsubscribing immediately on denial via
  `SseStream.close()`.
- `FakeChannelFanOut` from `@dads-framework/http/testing` records published
  events while still delivering live updates to test subscribers.

```ts
import { createChannelFanOut, createChannelStreamRoutes } from "@dads-framework/http/channels";

const fanOut = createChannelFanOut();
const channelRoutes = createChannelStreamRoutes({
  channelFanOut: fanOut,
  allowedChannels: ["orders.updated", "billing.updated"],
  canAccessScope: {
    check: ({ subject, scopeId }) => Promise.resolve(subject.id === "user-1" && scopeId === "ws-1"),
  },
});
```

## Audited live-environment ops actions

An operational escape hatch with no audit trail is a production incident
waiting for a witness. Import `@dads-framework/http/live-actions` to declare,
authorize, redact, and record live operational actions behind typed HTTP routes.

- `defineLiveAction(spec)` validates action names (`/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/`),
  descriptions (at least 10 characters), danger levels (`"safe"`, `"cautious"`,
  `"destructive"`), permission declarations, and Zod `inputSchema`.
- `LiveActionRegistry` registers unique actions and rejects duplicate names.
- `redactActionInput(value, customRedactor?)` recursively replaces sensitive
  keys (`password`, `secret`, `token`, `apiKey`, `authorization`, `cookie`,
  `privateKey`, `credential`) with `"[REDACTED]"` and handles circular
  references safely.
- `executeLiveAction(options)` checks authorization before parsing input,
  mints a UUIDv7 run ID, persists a `"running"` row with redacted input in a
  `LiveActionRunStore` (such as `InMemoryLiveActionRunStore`), runs the action,
  and records `"succeeded"` or `"failed"` with `finishedAt` (passing failed
  errors through an optional `redactError` hook on the action definition,
  execute options, or `createLiveActionRoutes`).
- `createLiveActionRoutes(options)` mounts four session-guarded routes under
  `basePath` (default `"/live-actions"`):
  - `GET /live-actions` — lists only actions the caller is authorized to run.
  - `POST /live-actions/:name/runs` — validates `{ reason, input }`, answers
    `404` for unknown or unauthorized actions, and returns `201` with the run
    record.
  - `GET /live-actions/runs` — lists recent runs filtered to actions the caller
    is authorized to run (`?actionName=&limit=`).
  - `GET /live-actions/runs/:runId` — reads one run, answering `404` when
    missing or unauthorized for that run's action.

```ts
import { permissionToken } from "@dads-framework/access";
import {
  createLiveActionRegistry,
  createLiveActionRoutes,
  defineLiveAction,
  InMemoryLiveActionRunStore,
} from "@dads-framework/http/live-actions";
import { z } from "zod";

const clearCache = defineLiveAction({
  name: "cache.clear",
  description: "Clear cached entries for a namespace",
  dangerLevel: "safe",
  permission: permissionToken("ops/cache", "clear"),
  inputSchema: z.strictObject({ namespace: z.string().min(1) }),
  execute: ({ input }) => Promise.resolve({ summary: `Cleared ${input.namespace}` }),
});

const liveActionRoutes = createLiveActionRoutes({
  registry: createLiveActionRegistry([clearCache]),
  store: new InMemoryLiveActionRunStore(),
  authorize: ({ subject }) => Promise.resolve(subject.id === "operator-1"),
});
```

## What it refuses to do

Readiness reports the results of probes supplied by the application.

Application code supplies identity, access policies, and business handlers. The HTTP kit enforces the declared route boundary and owns transport.

A public POST that only appends internal telemetry can declare
`resourcePolicy: { kind: "resource-free", purpose: "append-only-telemetry" }`.
Use status `200` and a bounded body schema. Return an acknowledgement of the
report. The telemetry entries remain internal to the application.

`mountFetchHandler` implements the shared `FetchHandler` protocol boundary.
Its transport conformance runs over a real Fastify socket and against the
contract package's independent in-memory Fetch host. The shared proof covers
GET and POST beneath a prefix. Fastify-specific hooks and limits have their own
tests.

A subject resolver can read the matched route's decoded `params` when its
session policy depends on a route parameter. Validate those values before
using them to select a policy.
