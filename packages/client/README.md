# @dads-framework/client

Use the browser request transport when several resource clients share API
credentials, response parsing, and session handling. It validates request
bodies and query strings, unwraps response envelopes, and exposes typed
errors. Put the calls in the domain's API client so browser views can work
with application-specific operations.

## Calling operation contracts

Pass a standalone operation contract from `@dads-framework/core/contract` to
`callApi(operation, input?)` to bind URL-encoded `:params`, validate `query`
and `body` before `fetch`, and parse the response envelope (including `{ data,
meta }` or paginated `{ items, meta }`). When an operation has no required
`params`, `query`, or `body`, omit the second argument or pass only `{ signal,
headers }`.

Compose a frozen, typed client for any subset of operations with
`createApiClient({ list: listNotesOp, get: getNoteOp })`. Each method delegates
to `callApi` with the operation's exact input and return types so consumers
depend only on the operations they call.

`requestBinary` accepts a bound route, validated body/query arguments, request-local
headers, and an abort signal. It returns bytes and uses the same credentials,
metadata, and typed failures as JSON requests. Callers set `accept` for the
endpoint's media type; its default is `application/octet-stream`.

It also owns the two rules every write shares on its way back to the screen:
who reports a failure (`FAILURE_PRESENTED_INLINE`) and how a write is shown
before the server answers (`optimisticRecordWrite`). The optimistic helper
patches cached reads by record `id`, restores them if the write is refused,
and refetches once it settles — it knows the shape of a page, never a
resource. Pass any implementation of the `OptimisticQueryCache` contract.
The TanStack Query client already implements those operations.

Its typed errors (`ApiError`, `UnauthorizedError`, `NetworkError`) stay
instances of their own class even when a script on the page has replaced the
global `Error` with a constructor that returns its own object: each constructor
re-points the result at its class. Every "expected refusal or real fault?"
decision in the app is an `instanceof` check on them, so losing the class turns
a 409 into a reported fault. Proven by `src/lib/api-error.test.ts`.

## Sending a prepared request

`sendApiRequest(dispatch)` is the request path beneath every verb above. Use it
when you need the `Response` itself, such as to read a header or a stream. It
returns only accepted responses. A refusal throws `ApiError` (a 401 throws
`UnauthorizedError` and announces it), a request with no response throws
`NetworkError`, and an abort is passed through unchanged.

An `ApiRequestDispatch` holds `path`, `method`, `body`, `search`, and `signal`,
with optional `headers` and `accept`. The `path` is used as given, so include the
`/api` prefix. Unlike the verbs, it does not validate `body` or `search`, so pass
values your contract schema has already parsed.

## Failed creates

`classifyCreateMutationFailure(error)` returns a `CreateSaveFailureKind` that
says whether a retry must reuse the create's idempotency key.

| Kind              | Failure                                          | Idempotency key                  |
| ----------------- | ------------------------------------------------ | -------------------------------- |
| `rejected_4xx`    | Any 4xx except 408 and 429                       | Use a fresh one once edited      |
| `still_finishing` | 503 with error code `SITE_WRITE_PENDING`         | Keep it; the write is in flight  |
| `retryable`       | Everything else, including network and 5xx cases | Keep it; the outcome may be open |

The function only classifies. Your application creates the key, sends it, and
decides when to retry.

## Stale saves

Use `saveWithRefresh({ save, refresh })` to refresh the authorized record after an HTTP 409 with `ROW_VERSION_CONFLICT`. The result separates a saved value from the latest record for draft review. Save retries remain explicit actions. See the [versioned update guide](../../docs/architecture/stale-save.md).

## Try it

In a browser TypeScript app, install the transport and the packages that
define the route and its response schema.

```sh
npm install @dads-framework/client @dads-framework/core/contract zod@^4
```

Have your app serve same-origin `GET /api/status` with an HTTP 200 JSON response
of `{"data":{"ok":true}}`, then call this from a browser module.

<!-- dads:check-example -->

```ts
import { defineRoute } from "@dads-framework/core/contract";
import { getFromApi } from "@dads-framework/client";
import { z } from "zod";

const status = defineRoute("GET", "/status", () => "/status");
const result = await getFromApi({
  route: status.bind(),
  returns: z.object({ ok: z.boolean() }),
});
console.log(result.ok);
```

The transport adds the `/api` prefix, unwraps `data`, and validates the payload.
The console prints `true`. Change the response to `{"data":{"ok":"yes"}}` to
see the call reject with a schema validation error.

The [starter's notes API client](../../apps/kit-workbench/domains/notes/web-client/index.ts)
uses `getFromApi` with a tenant-bound route and a response schema to load
feature state.

## What it refuses to do

The transport parses replies through the caller's schema. Application code owns rendering, retry decisions, and query-cache keys.
