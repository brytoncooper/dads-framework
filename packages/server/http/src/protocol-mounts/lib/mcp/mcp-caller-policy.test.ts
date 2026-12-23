import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { defineMcpTool, type McpCaller, type ResolveMcpBearer } from "../../../index.js";

import { createMcpEndpoint, type McpEndpointOptions } from "./mcp-endpoint.js";

const CALLBACK = "https://client.example.com/callback";
type Grant = NonNullable<Awaited<ReturnType<ResolveMcpBearer>>>;

const callers: McpCaller[] = [];
beforeEach(() => {
  callers.length = 0;
});

function tool(name: string) {
  return defineMcpTool({
    name,
    title: name,
    description: name,
    inputSchema: z.object({}),
    run: (_input, caller) => {
      callers.push(caller);
      return Promise.resolve({ content: [] });
    },
  });
}

const toolSets: McpEndpointOptions["toolSets"] = [
  { scope: "notes", tools: [tool("notes_list")] },
  { scope: "ops", tools: [tool("ops_restart")], audience: "platform-staff" },
];

/** Asks an endpoint one JSON-RPC question as whoever the grant describes. */
async function ask(
  grant: Partial<Grant>,
  method: string,
  params: Record<string, unknown> = {},
  options: Partial<McpEndpointOptions> = {},
): Promise<{ status: number; body: string }> {
  const endpoint = createMcpEndpoint({
    toolSets,
    serverInfo: { name: "example", version: "1.0.0" },
    resolveBearer: () => Promise.resolve({ userId: "user-1", scopes: ["notes", "ops"], ...grant }),
    resourceMetadataUrl: "https://api.example.com/.well-known/oauth-protected-resource",
    allowedOrigins: [],
    maxRequestBytes: 10_000,
    maxResultBytes: 10_000,
    ...options,
  });
  const response = await endpoint(
    new Request("https://api.example.com/mcp", {
      method: "POST",
      headers: { authorization: "Bearer token", "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  );
  return { status: response.status, body: await response.text() };
}

describe("MCP clientRedirectUris", () => {
  it("hands tools the redirect URIs the client registered", async () => {
    await ask({ clientRedirectUris: [CALLBACK] }, "tools/call", { name: "notes_list" });
    expect(callers[0]?.clientRedirectUris).toEqual([CALLBACK]);
  });

  it.each<[string, readonly string[] | undefined, number]>([
    ["a listed client", [CALLBACK], 200],
    ["a client with one unlisted URI", [CALLBACK, "https://elsewhere.example.com/callback"], 403],
    ["a near match", [`${CALLBACK}/`], 403],
    ["a client that registered none", [], 403],
    ["a grant that does not say", undefined, 403],
  ])("under an allowlist, answers %s", async (_name, clientRedirectUris, status) => {
    const answer = await ask(
      clientRedirectUris === undefined ? {} : { clientRedirectUris },
      "ping",
      {},
      {
        clientRedirectUris: [CALLBACK],
      },
    );
    expect(answer.status).toBe(status);
  });

  it("accepts every client without an allowlist", async () => {
    expect((await ask({}, "ping")).status).toBe(200);
  });
});

describe("MCP tool set audience", () => {
  it("lists and runs the set for a caller in the audience", async () => {
    const staff = { audiences: ["platform-staff"] };
    expect((await ask(staff, "tools/list")).body).toContain("ops_restart");
    await ask(staff, "tools/call", { name: "ops_restart" });
    expect(callers).toHaveLength(1);
  });

  it("hides and refuses it for everyone else, whatever their scopes", async () => {
    const listed = await ask({}, "tools/list");
    expect(listed.body).toContain("notes_list");
    expect(listed.body).not.toContain("ops_restart");
    expect((await ask({}, "tools/call", { name: "ops_restart" })).body).toContain("Unknown tool: ops_restart");
    expect(callers).toEqual([]);
  });

  it("leaves the whole decision to isToolSetOn when one is supplied", async () => {
    const asked: unknown[] = [];
    const answer = await ask(
      {},
      "tools/list",
      {},
      {
        isToolSetOn: (toolSet) => {
          asked.push(toolSet.audience);
          return Promise.resolve(true);
        },
      },
    );
    expect(asked).toEqual([undefined, "platform-staff"]);
    expect(answer.body).toContain("ops_restart");
  });

  it("hands caller.scopes to both isToolSetOn and tools from the bearer grant", async () => {
    const seenByPolicy: (readonly string[] | undefined)[] = [];
    const listed = await ask(
      { scopes: ["notes", "read:extra"] },
      "tools/list",
      {},
      {
        isToolSetOn: (_toolSet, caller) => {
          seenByPolicy.push(caller.scopes);
          return Promise.resolve(true);
        },
      },
    );
    expect(listed.status).toBe(200);
    expect(seenByPolicy).toEqual([["notes", "read:extra"]]);

    seenByPolicy.length = 0;
    const called = await ask(
      { scopes: ["notes", "read:extra"] },
      "tools/call",
      { name: "notes_list" },
      {
        isToolSetOn: (_toolSet, caller) => {
          seenByPolicy.push(caller.scopes);
          return Promise.resolve(true);
        },
      },
    );
    expect(called.status).toBe(200);
    expect(seenByPolicy).toEqual([["notes", "read:extra"]]);
    expect(callers[0]?.scopes).toEqual(["notes", "read:extra"]);
  });
});
