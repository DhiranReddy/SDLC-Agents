import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { authenticate, currentUser, requireRole } from "../auth/middleware.js";
import { createMcpServer, deleteMcpServer, listMcpServers, testMcpServer, updateMcpServer } from "../mcp-servers/service.js";
import { SERVER_NAME_PATTERN } from "../mcp-servers/validation.js";
import { adminRoles, type UserRole } from "../models.js";
import { bearer, errorResponse } from "./auth.js";

const TAG = "MCP servers";
const superAdmin: readonly UserRole[] = adminRoles;

const serverOut = z.object({
  id: z.string().uuid(),
  name: z.string(),
  url: z.string(),
  host: z.string(),
  header_names: z.array(z.string()).describe("Header values are write-only and never returned"),
  is_enabled: z.boolean(),
  tools: z.array(z.string()).describe("Tool names found on the last successful connection"),
  last_error: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});
const name = z.string().trim().regex(SERVER_NAME_PATTERN, "2-40 lowercase letters, digits and hyphens, starting with a letter or digit")
  .describe("Used as the tool-name prefix: <name>__<tool>");
const url = z.string().trim().min(1).max(2000).describe("Streamable HTTP endpoint (https)");
const headers = z.record(z.string().max(100), z.string().max(4000))
  .describe("Request headers such as Authorization; stored encrypted and never returned");
const params = z.object({ server_id: z.string().uuid() });

/** Workspace MCP servers. */
export async function mcpServerRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.get("/mcp-servers", {
    preHandler: authenticate,
    schema: { tags: [TAG], summary: "External MCP servers the chat agent can use", security: bearer, response: { 200: z.object({ items: z.array(serverOut) }) } },
  }, async (request) => ({ items: await listMcpServers(currentUser(request).org_id) }));

  app.post("/mcp-servers", {
    preHandler: requireRole(superAdmin),
    schema: {
      tags: [TAG],
      summary: "Add an external MCP server",
      description: "Super admin only. The URL must use https and may not point at private or internal addresses (outside development).",
      security: bearer,
      body: z.object({ name, url, headers: headers.optional(), is_enabled: z.boolean().optional() }),
      response: { 201: serverOut, 400: errorResponse, 409: errorResponse },
    },
  }, async (request, reply) => reply.code(201).send(await createMcpServer(currentUser(request), request.body)));

  app.patch("/mcp-servers/:server_id", {
    preHandler: requireRole(superAdmin),
    schema: {
      tags: [TAG],
      summary: "Change an external MCP server",
      description: "Super admin only. `headers` replaces every stored header ({} removes them); they must be re-entered when the URL moves to another host.",
      security: bearer,
      params,
      body: z.object({ name: name.optional(), url: url.optional(), headers: headers.optional(), is_enabled: z.boolean().optional() }),
      response: { 200: serverOut, 400: errorResponse, 404: errorResponse, 409: errorResponse },
    },
  }, async (request) => updateMcpServer(currentUser(request), request.params.server_id, request.body));

  app.delete("/mcp-servers/:server_id", {
    preHandler: requireRole(superAdmin),
    schema: { tags: [TAG], summary: "Remove an external MCP server", security: bearer, params, response: { 204: z.null(), 404: errorResponse } },
  }, async (request, reply) => {
    await deleteMcpServer(currentUser(request), request.params.server_id);
    return reply.code(204).send(null);
  });

  app.post("/mcp-servers/:server_id/test", {
    preHandler: requireRole(superAdmin),
    schema: {
      tags: [TAG],
      summary: "Connect to the server and list its tools",
      description: "Stores the tools found (or the error) on the server.",
      security: bearer,
      params,
      response: {
        200: z.object({
          ok: z.boolean(),
          error: z.string().nullable(),
          tools: z.array(z.object({ name: z.string(), description: z.string() })),
          server: serverOut,
        }),
        404: errorResponse,
      },
    },
  }, async (request) => testMcpServer(currentUser(request), request.params.server_id));
}
