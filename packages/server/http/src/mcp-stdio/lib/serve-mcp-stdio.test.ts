import { PassThrough, Readable, Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { currentAuditActor } from "@dads-framework/core/audit-actor";

import { defineMcpTool, type McpCaller } from "../../index.js";
import type { McpFailure } from "../../protocol-mounts/index.js";
import { type McpStdioOptions, serveMcpStdio } from "../index.js";

const callers: McpCaller[] = [];

const echo = defineMcpTool({
  name: "echo",
  title: "Echo",
  description: "Says it back.",
  inputSchema: z.object({ text: z.string().min(1), delayMs: z.number().default(0) }),
  run: async ({ text, delayMs }, caller) => {
    callers.push(caller);
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    return { content: [{ type: "text", text }] };
  },
});

const whoAmI = defineMcpTool({
  name: "who_am_i",
  title: "Who am I",
  description: "Reports the audit actor.",
  inputSchema: z.object({}),
  run: () => Promise.resolve({ content: [{ type: "text", text: currentAuditActor()?.id ?? "nobody" }] }),
});

const broken = defineMcpTool({
  name: "broken",
  title: "Broken",
  description: "Always throws.",
  inputSchema: z.object({}),
  run: () => Promise.reject(new Error("secret database detail")),
});

function optionsWith(overrides: Partial<McpStdioOptions> = {}): McpStdioOptions {
  return {
    toolSets: [
      { scope: "notes", tools: [echo, whoAmI] },
      { scope: "ops", tools: [broken] },
    ],
    serverInfo: { name: "example", version: "1.0.0" },
    maxResultBytes: 10_000,
    caller: { subject: { type: "user", id: "user-1" } },
    ...overrides,
  };
}

function collector(): { stream: Writable; text: () => string } {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      chunks.push(chunk.toString("utf8"));
      done();
    },
  });
  return { stream, text: () => chunks.join("") };
}

const answerSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number(), z.null()]),
  result: z.record(z.string(), z.unknown()).optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
});

function answersIn(text: string) {
  return text
    .split("\n")
    .slice(0, -1)
    .map((line) => answerSchema.parse(JSON.parse(line)));
}

/** Runs one whole session: everything in `chunks`, then end of input. */
async function session(chunks: readonly (string | Buffer)[], overrides: Partial<McpStdioOptions> = {}) {
  const output = collector();
  await serveMcpStdio(optionsWith({ input: Readable.from(chunks), output: output.stream, ...overrides }));
  return { text: output.text(), answers: answersIn(output.text()), output: output.stream };
}

function rpc(id: number, method: string, params?: unknown): string {
  return `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`;
}

const call = (id: number, name: string, args: unknown = {}): string => rpc(id, "tools/call", { name, arguments: args });

describe("serveMcpStdio: protocol", () => {
  it("initializes, stays silent for the notification, lists the tools, and runs one", async () => {
    const { answers } = await session([
      rpc(1, "initialize", { protocolVersion: "2025-06-18" }),
      '{"jsonrpc":"2.0","method":"notifications/initialized"}\n',
      rpc(2, "tools/list"),
      call(3, "echo", { text: "hi" }),
    ]);
    expect(answers.map((answer) => answer.id)).toEqual([1, 2, 3]);
    expect(answers[0]?.result).toMatchObject({ protocolVersion: "2025-06-18", serverInfo: { name: "example" } });
    expect(answers[1]?.result).toMatchObject({
      tools: [{ name: "echo" }, { name: "who_am_i" }, { name: "broken" }],
    });
    expect(answers[2]?.result).toEqual({ content: [{ type: "text", text: "hi" }] });
  });

  it("runs each call as the named caller, with a request id of its own", async () => {
    callers.length = 0;
    await session([call(1, "echo", { text: "a" }), call(2, "echo", { text: "b" })], {
      caller: { subject: { type: "user", id: "user-7" }, clientId: "desktop" },
    });
    expect(callers).toMatchObject([
      { subject: { id: "user-7" }, clientId: "desktop" },
      { subject: { id: "user-7" }, clientId: "desktop" },
    ]);
    expect(new Set(callers.map((caller) => caller.requestId)).size).toBe(2);
  });

  it("runs tools under the caller's audit actor", async () => {
    const { answers } = await session([call(1, "who_am_i")], {
      auditActorForSubject: ({ subject, requestId }) => ({ kind: "user", id: subject?.id ?? "", requestId }),
    });
    expect(answers[0]?.result).toEqual({ content: [{ type: "text", text: "user-1" }] });
  });

  it("narrows the tools to the scopes it was given", async () => {
    const { answers } = await session([rpc(1, "tools/list"), call(2, "broken")], { scopes: ["notes"] });
    expect(JSON.stringify(answers[0])).not.toContain("broken");
    expect(answers[1]).toMatchObject({ id: 2, error: { code: -32600 } });
  });

  it("populates caller.scopes for both isToolSetOn and tool handlers", async () => {
    callers.length = 0;
    const seenByPolicy: (readonly string[] | undefined)[] = [];
    await session([rpc(1, "tools/list"), call(2, "echo", { text: "scoped" })], {
      scopes: ["notes", "extra"],
      isToolSetOn: (_toolSet, caller) => {
        seenByPolicy.push(caller.scopes);
        return Promise.resolve(true);
      },
    });
    expect(seenByPolicy).toEqual([
      ["notes", "extra"],
      ["notes", "extra"],
    ]);
    expect(callers[0]?.scopes).toEqual(["notes", "extra"]);

    callers.length = 0;
    await session([call(1, "echo", { text: "default-scopes" })]);
    expect(callers[0]?.scopes).toEqual(["notes", "ops"]);
  });
});

describe("serveMcpStdio: framing", () => {
  it("reassembles messages split anywhere, a multi-byte character included", async () => {
    const bytes = Buffer.from(call(1, "echo", { text: "naïve 🚜" }) + rpc(2, "ping"));
    const { answers } = await session(Array.from(bytes, (byte) => Buffer.from([byte])));
    expect(answers).toMatchObject([
      { id: 1, result: { content: [{ text: "naïve 🚜" }] } },
      { id: 2, result: {} },
    ]);
  });

  it("splits only on newlines, not on a line separator inside a JSON string", async () => {
    const { answers } = await session([call(1, "echo", { text: "a b c" })]);
    expect(answers).toMatchObject([{ id: 1, result: { content: [{ text: "a b c" }] } }]);
  });

  it("accepts CRLF, skips blank lines, and reads a last line with no newline", async () => {
    const { answers } = await session(["\n", "  \r\n", rpc(1, "ping").replace("\n", "\r\n"), rpc(2, "ping").trimEnd()]);
    expect(answers.map((answer) => answer.id)).toEqual([1, 2]);
  });

  it("writes one line per answer in arrival order, even behind a slow tool", async () => {
    const { text, answers } = await session([call(1, "echo", { text: "slow\nline", delayMs: 20 }) + rpc(2, "ping")]);
    expect(text.match(/\n/g)).toHaveLength(2);
    expect(answers.map((answer) => answer.id)).toEqual([1, 2]);
  });
});

describe("serveMcpStdio: errors", () => {
  it.each([
    ["a line that is not JSON", "{nope\n", -32700],
    ["a batch", `[${rpc(1, "ping").trimEnd()}]\n`, -32600],
    ["JSON that is not JSON-RPC", '{"hello":"world"}\n', -32600],
    ["a message over the size limit", rpc(1, "ping", { padding: "x".repeat(500) }), -32600],
  ])("refuses %s and keeps serving", async (_name, line, code) => {
    const { answers } = await session([line, rpc(9, "ping")], { maxRequestBytes: 200 });
    expect(answers).toMatchObject([
      { id: null, error: { code } },
      { id: 9, result: {} },
    ]);
  });

  it("answers an unknown method and an unknown tool as protocol errors", async () => {
    const { answers } = await session([rpc(1, "resources/list"), call(2, "missing")]);
    expect(answers).toMatchObject([{ error: { code: -32601 } }, { error: { code: -32602 } }]);
  });

  it("hides a tool's thrown error from the client and reports it", async () => {
    const failures: McpFailure[] = [];
    const { text, answers } = await session([call(1, "broken"), rpc(2, "ping")], {
      onFailure: (failure) => failures.push(failure),
    });
    expect(answers).toMatchObject([{ id: 1, result: { isError: true } }, { id: 2 }]);
    expect(text).not.toContain("secret");
    expect(failures).toMatchObject([{ tool: "broken", error: { message: "secret database detail" } }]);
  });

  it("survives a fault outside any tool", async () => {
    const failures: McpFailure[] = [];
    const { answers } = await session([rpc(1, "tools/list"), rpc(2, "ping")], {
      isToolSetOn: () => Promise.reject(new Error("flags are down")),
      onFailure: (failure) => failures.push(failure),
    });
    expect(answers).toMatchObject([
      { id: 1, error: { code: -32603 } },
      { id: 2, result: {} },
    ]);
    expect(failures).toMatchObject([{ tool: undefined }]);
  });
});

describe("serveMcpStdio: shutdown", () => {
  it("resolves at end of input, after the call in flight, leaving the output open", async () => {
    const input = new PassThrough();
    const output = collector();
    const served = serveMcpStdio(optionsWith({ input, output: output.stream }));
    input.end(call(1, "echo", { text: "last", delayMs: 30 }));
    await served;
    expect(answersIn(output.text())).toMatchObject([{ id: 1 }]);
    expect(output.stream.writableEnded).toBe(false);
  });

  it("resolves when the input closes without ending", async () => {
    const input = new PassThrough();
    const served = serveMcpStdio(optionsWith({ input, output: collector().stream }));
    input.destroy();
    await expect(served).resolves.toBeUndefined();
  });

  it("resolves and stops reading when the client hangs up on the output", async () => {
    const input = new PassThrough();
    const output = new Writable({
      write(_chunk, _encoding, done) {
        done(Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
      },
    });
    const served = serveMcpStdio(optionsWith({ input, output }));
    input.write(rpc(1, "ping"));
    await expect(served).resolves.toBeUndefined();
    expect(input.destroyed).toBe(true);
  });

  it("rejects when a stream breaks for any other reason", async () => {
    const input = new PassThrough();
    const served = serveMcpStdio(optionsWith({ input, output: collector().stream }));
    input.destroy(new Error("disk on fire"));
    await expect(served).rejects.toThrow("disk on fire");
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "refuses invalid maxRequestBytes %s",
    async (maxRequestBytes) => {
      const input = new PassThrough();
      await expect(serveMcpStdio(optionsWith({ input, output: collector().stream, maxRequestBytes }))).rejects.toThrow(
        RangeError,
      );
    },
  );
});
