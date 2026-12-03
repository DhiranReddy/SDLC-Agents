import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { currentUser, requireRole } from "../auth/middleware.js";
import { appStatus, associateInstallation, removeInstallation } from "../connections/github-app.js";
import { adminRoles } from "../models.js";
import { bearer } from "./auth.js";

const installation = z.object({
  installation_id: z.string(),
  account_id: z.string(),
  account_login: z.string(),
  account_type: z.enum(["User", "Organization"]),
});
const status = z.object({ configured: z.boolean(), install_url: z.string().nullable(), installation: installation.nullable() });

export async function githubAppRoutes(fastify: FastifyInstance) {
  const app = fastify.withTypeProvider<ZodTypeProvider>();
  const preHandler = requireRole(adminRoles);
  app.get("/connections/github-app", {
    preHandler,
    schema: { tags: ["GitHub App"], security: bearer, response: { 200: status } },
  }, async (request) => appStatus(currentUser(request).org_id));
  app.put("/connections/github-app", {
    preHandler,
    schema: {
      tags: ["GitHub App"], security: bearer,
      body: z.object({ installation_id: z.string().regex(/^[1-9]\d{0,14}$/) }),
      response: { 200: status },
    },
  }, async (request) => associateInstallation(currentUser(request), request.body.installation_id));
  app.delete("/connections/github-app", {
    preHandler, schema: { tags: ["GitHub App"], security: bearer, response: { 204: z.null() } },
  }, async (request, reply) => {
    await removeInstallation(currentUser(request));
    return reply.code(204).send(null);
  });
}
