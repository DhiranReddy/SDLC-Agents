import type { FastifyInstance } from "fastify";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { platformServer } from "../agent/servers/platform.js";
import { authenticate, currentUser } from "../auth/middleware.js";

const methodNotAllowed = {
  jsonrpc: "2.0",
  error: { code: -32000, message: "Method not allowed: this MCP server is stateless; send JSON-RPC requests with POST /mcp" },
  id: null,
};

/**
 * MCP over Streamable HTTP for external clients (VS Code, Claude Desktop, other agents).
 * Each request authenticates with the same bearer access token as the REST API and gets its own
 * stateless platform server scoped to that user, so tools enforce the user's org and role.
 */
export async function mcpRoutes(app: FastifyInstance): Promise<void> {
  app.post("/mcp", {
    preHandler: authenticate,
    schema: {
      tags: ["MCP"],
      summary: "MCP endpoint (Streamable HTTP, stateless)",
      description: "JSON-RPC MCP endpoint exposing the sdlc-platform tools (onboarding, tickets, fixes, pull requests, notifications). "
        + "Send `Authorization: Bearer <access_token>` and `Accept: application/json, text/event-stream`.",
      security: [{ bearerAuth: [] }],
    },
  }, async (request, reply) => {
    const server = platformServer({ user: currentUser(request), session_id: null });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    reply.hijack();
    reply.raw.on("close", () => {
      void transport.close().catch(() => undefined);
      void server.close().catch(() => undefined);
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(request.raw, reply.raw, request.body);
    } catch (error) {
      request.log.error({ err: error }, "MCP request failed");
      if (!reply.raw.headersSent) {
        reply.raw.writeHead(500, { "Content-Type": "application/json" });
        reply.raw.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null }));
      }
    }
  });

  for (const method of ["GET", "DELETE"] as const) {
    app.route({ method, url: "/mcp", schema: { hide: true }, handler: async (_request, reply) => reply.code(405).header("Allow", "POST").send(methodNotAllowed) });
  }
}
