# `@dads-framework/http/protocol-mounts`

Mount an existing Fetch protocol handler without translating its routes into
Dads route cards. The API composition root owns the mount prefix. Domains
define MCP tools with the main [HTTP package](../../README.md). Composition
uses `createMcpEndpoint` to serve those tools over MCP.

## Try it

```ts
import { mountFetchHandler } from "@dads-framework/http/protocol-mounts";

await app.register(
  mountFetchHandler({
    handler: () => Promise.resolve(new Response("Ready")),
  }),
  { prefix: "/example" },
);
```

Send a GET or POST request to `/example/status` on the running app to receive `Ready`. Keep the
prefix literal so the host can inspect the mount. Use the `methods` option for
protocols that need additional verbs. Explicit method lists also control whether
HEAD is forwarded.

## Who may use the MCP endpoint

`resolveBearer` reports the bearer's user and `scopes` (also forwarded on
`caller.scopes` to both `isToolSetOn` and tool handlers), and may report
optional client and audience details. Tools read all of them on their caller.

- `clientRedirectUris` lists the redirect URIs the OAuth client registered.
  Pass `clientRedirectUris` to `createMcpEndpoint` to serve only clients whose
  every registered URI is on that list. URIs are compared exactly. A client
  with an unlisted URI, or a grant that reports none, gets 403. Without the
  option, every client the resolver accepts is served.
- `audiences` lists the audiences the user is in. A tool set with an
  `audience` is neither listed nor callable for anyone outside it.

An `isToolSetOn` you supply replaces the audience check. Call `isInAudience`
from the main package inside it to keep both.

To serve the same tool sets to a local client without HTTP, use
[`@dads-framework/http/mcp-stdio`](../../README.md#mcp-tools-over-stdio).

## Why this is its own project, nested inside the kit it belongs to

The separate export lets application route code use the HTTP contract without
loading protocol handlers. The bridge converts incoming requests to WHATWG
`Request` objects and forwards the handler's `Response`. The MCP endpoint owns
JSON-RPC and its authorization metadata.
