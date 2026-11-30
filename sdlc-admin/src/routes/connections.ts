import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { safeRedirectPath } from "../auth/google.js";
import { authenticate, currentUser, requireRole } from "../auth/middleware.js";
import { settings } from "../config.js";
import { connectionProviders, type ConnectionProvider } from "../connections/providers.js";
import { listAccessibleRepositories } from "../connections/repositories.js";
import { completeConnection, deleteConnection, listConnections, startConnection } from "../connections/service.js";
import { adminRoles } from "../models.js";
import { bearer, errorResponse } from "./auth.js";

const TAG = "Connected accounts (OAuth)";
const providerParam = z.object({ provider: z.enum(connectionProviders) });

export async function connectionRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.get("/connections", {
    preHandler: authenticate,
    schema: {
      tags: [TAG],
      summary: "List the user's connected GitHub / Azure DevOps / Atlassian accounts",
      security: bearer,
      response: {
        200: z.object({
          items: z.array(z.object({
            id: z.string().uuid(),
            provider: z.enum(connectionProviders),
            account_name: z.string().nullable(),
            scopes: z.string().nullable(),
            metadata: z.record(z.unknown()).describe("Atlassian: accessible Jira sites. Azure DevOps: organizations."),
            connected_at: z.string(),
          })),
        }),
      },
    },
  }, async (request) => ({ items: await listConnections(currentUser(request).id) }));

  app.get("/connections/:provider/authorize", {
    preHandler: authenticate,
    schema: {
      tags: [TAG],
      summary: "Start an OAuth connection",
      description: "Returns the provider's consent URL. The frontend navigates the browser there; the provider returns to /connections/{provider}/callback, which redirects back to redirect_to with ?connected=<provider> or ?connection_error=<message>.",
      security: bearer,
      params: providerParam,
      querystring: z.object({ redirect_to: z.string().max(500).optional().describe("Frontend path, e.g. /onboarding") }),
      response: { 200: z.object({ authorize_url: z.string() }), 503: errorResponse },
    },
  }, async (request) => startConnection(currentUser(request), request.params.provider, safeRedirectPath(request.query.redirect_to)));

  app.get("/connections/:provider/callback", {
    schema: {
      hide: true,
      params: providerParam,
      querystring: z.object({ code: z.string().optional(), state: z.string().optional(), error: z.string().optional(), error_description: z.string().optional() }),
    },
  }, async (request, reply) => {
    const provider = request.params.provider as ConnectionProvider;
    let redirectTo = "/";
    const target = new URL(settings.APP_FRONTEND_URL);
    try {
      if (request.query.error) throw new Error(request.query.error_description ?? request.query.error);
      redirectTo = (await completeConnection(provider, request.query.code, request.query.state)).redirect_to ?? "/";
      const [pathname, search] = redirectTo.split("?");
      target.pathname = pathname;
      target.search = search ?? "";
      target.searchParams.set("connected", provider);
    } catch (error) {
      request.log.warn({ err: error, provider }, "OAuth connection failed");
      target.pathname = redirectTo;
      target.searchParams.set("connection_error", error instanceof Error ? error.message.slice(0, 300) : "connection_failed");
      target.searchParams.set("provider", provider);
    }
    return reply.redirect(target.toString());
  });

  app.delete("/connections/:provider", {
    preHandler: authenticate,
    schema: { tags: [TAG], summary: "Disconnect an account (its stored tokens are deleted)", security: bearer, params: providerParam, response: { 204: z.null(), 404: errorResponse } },
  }, async (request, reply) => {
    await deleteConnection(currentUser(request), request.params.provider);
    return reply.code(204).send(null);
  });

  app.get("/connections/:provider/repositories", {
    preHandler: requireRole(adminRoles),
    schema: {
      tags: [TAG],
      summary: "Repositories the connected account can access (for the onboarding dropdown)",
      security: bearer,
      params: z.object({ provider: z.enum(["github", "azure_devops"]) }),
      response: {
        200: z.object({
          items: z.array(z.object({ full_name: z.string(), url: z.string(), default_branch: z.string().nullable(), private: z.boolean(), organization: z.string().nullable() })),
        }),
        412: errorResponse,
      },
    },
  }, async (request) => ({ items: await listAccessibleRepositories(currentUser(request), request.params.provider) }));
}
