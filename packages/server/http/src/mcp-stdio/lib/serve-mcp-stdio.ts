import { randomUUID } from "node:crypto";
import type { Readable, Writable } from "node:stream";

import type { McpCaller } from "../../lib/mcp/mcp-tool.js";
import {
  JSON_RPC_ERROR,
  type JsonRpcAnswer,
  jsonRpcError,
  type JsonRpcRequest,
  receiveMessage,
} from "../../protocol-mounts/lib/mcp/json-rpc.js";
import {
  createMcpMethods,
  type McpMethods,
  type McpMethodsOptions,
} from "../../protocol-mounts/lib/mcp/mcp-methods.js";
import { type InputLine, readLines } from "./read-lines.js";
import { isClientGone, LineWriter } from "./write-lines.js";

/**
 * The stdio MCP transport: one JSON-RPC message per line, both ways, for the
 * same tool sets `createMcpEndpoint` serves over HTTP. There is no server and
 * no bearer. Whoever started the process is the caller, so the composition
 * root names them once.
 */

const DEFAULT_MAX_REQUEST_BYTES = 1_048_576;

export type McpStdioOptions = McpMethodsOptions &
  Readonly<{
    /** The person every call runs as. Each request gets its own request id and the session's effective scopes. */
    caller: Omit<McpCaller, "requestId" | "scopes">;
    /** The scopes this process grants. Defaults to every tool set's, since no token narrows them. */
    scopes?: readonly string[];
    /** The longest message accepted, in bytes. Default 1 MiB. */
    maxRequestBytes?: number;
    /** Where messages arrive. Default `process.stdin`. */
    input?: Readable;
    /** Where answers go, and nothing else may. Default `process.stdout`. */
    output?: Writable;
  }>;

/**
 * Serves MCP over a pair of streams until the client goes away, which is
 * `input` ending or closing, or `output` refusing a write because its reader
 * hung up. Then it resolves, with every request already read answered. It
 * never ends `output` or exits the process: the entrypoint that awaited it
 * closes what it opened. A stream that fails for any other reason rejects.
 *
 * Requests are answered one at a time in arrival order, so a slow tool delays
 * what follows it, a ping included.
 */
export async function serveMcpStdio(options: McpStdioOptions): Promise<void> {
  const answerLine = createLineAnswerer(options);
  const writer = new LineWriter(options.output ?? process.stdout);
  try {
    for await (const line of readLines(
      options.input ?? process.stdin,
      options.maxRequestBytes ?? DEFAULT_MAX_REQUEST_BYTES,
    )) {
      const answer = await answerLine(line);
      if (answer !== null) await writer.write(JSON.stringify(answer));
    }
  } catch (error) {
    if (!isClientGone(error)) throw error;
  } finally {
    writer.release();
  }
}

/** What one line of input is owed, or null for nothing. */
function createLineAnswerer(options: McpStdioOptions): (line: InputLine) => Promise<JsonRpcAnswer | null> {
  const methods = createMcpMethods(options);
  const scopes = options.scopes ?? [...new Set(options.toolSets.map((toolSet) => toolSet.scope))];
  return async (line) => {
    if (line.kind === "too-long") {
      return jsonRpcError(null, JSON_RPC_ERROR.invalidRequest, "The message is over this server's size limit");
    }
    if (line.text.trim() === "") return null;
    const received = receiveMessage(line.text);
    switch (received.kind) {
      case "refused":
        return jsonRpcError(null, received.code, received.message);
      case "nothing-owed":
        return null;
      case "request":
        return answerRequest(methods, received.request, options, scopes);
    }
  };
}

/** One request's answer. A fault outside a tool is reported and answered, so the session outlives it. */
async function answerRequest(
  methods: McpMethods,
  request: JsonRpcRequest,
  options: McpStdioOptions,
  scopes: readonly string[],
): Promise<JsonRpcAnswer> {
  const requestId = randomUUID();
  try {
    const outcome = await methods.answer(request, { caller: { ...options.caller, requestId, scopes }, scopes });
    return outcome.answer;
  } catch (error) {
    options.onFailure?.({ tool: undefined, requestId, error });
    return jsonRpcError(request.id, JSON_RPC_ERROR.internalError, "The MCP server failed unexpectedly");
  }
}
