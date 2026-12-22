/**
 * `@dads-framework/http/mcp-stdio` — the MCP tools a composition root serves
 * over HTTP, over stdin and stdout instead. Its own entry point because the
 * process that runs it hosts no HTTP server, and nothing it loads does either.
 */
export { type McpStdioOptions, serveMcpStdio } from "./lib/serve-mcp-stdio.js";
