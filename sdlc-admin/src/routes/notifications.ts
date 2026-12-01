import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { authenticate, currentUser, requireRole } from "../auth/middleware.js";
import { adminRoles } from "../models.js";
import { notificationEvents } from "../notifications/message.js";
import { channelKinds } from "../notifications/senders.js";
import { createChannel, deleteChannel, listChannels, testChannel } from "../notifications/service.js";
import { bearer, errorResponse } from "./auth.js";

const TAG = "Notifications";
const channelOut = z.object({
  id: z.string().uuid(),
  project_id: z.string().uuid().nullable(),
  kind: z.enum(channelKinds),
  name: z.string(),
  events: z.array(z.string()),
  is_enabled: z.boolean(),
  created_at: z.string(),
});
const channelParams = z.object({ channel_id: z.string().uuid() });

export async function notificationRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.post("/notification-channels", {
    preHandler: requireRole(adminRoles),
    schema: {
      tags: [TAG],
      summary: "Add a Slack / Teams / Outlook / Gmail channel",
      description: "target: Slack incoming webhook URL, Teams Workflows webhook URL, or comma-separated email addresses (Outlook/Gmail). Stored encrypted. Omit project_id to apply to every project.",
      security: bearer,
      body: z.object({
        kind: z.enum(channelKinds),
        name: z.string().trim().min(1).max(200),
        target: z.string().trim().min(1).max(2000),
        project_id: z.string().uuid().nullable().optional(),
        events: z.array(z.enum(notificationEvents)).min(1).default([...notificationEvents]),
      }),
      response: { 201: channelOut, 400: errorResponse, 404: errorResponse },
    },
  }, async (request, reply) => reply.code(201).send(await createChannel(currentUser(request), request.body)));

  app.get("/notification-channels", {
    preHandler: authenticate,
    schema: { tags: [TAG], summary: "List notification channels", security: bearer, response: { 200: z.object({ items: z.array(channelOut) }) } },
  }, async (request) => ({ items: await listChannels(currentUser(request).org_id) }));

  app.post("/notification-channels/:channel_id/test", {
    preHandler: requireRole(adminRoles),
    schema: { tags: [TAG], summary: "Send a test notification", security: bearer, params: channelParams, response: { 200: z.object({ sent: z.boolean() }), 404: errorResponse, 503: errorResponse } },
  }, async (request) => testChannel(currentUser(request), request.params.channel_id));

  app.delete("/notification-channels/:channel_id", {
    preHandler: requireRole(adminRoles),
    schema: { tags: [TAG], summary: "Delete a notification channel", security: bearer, params: channelParams, response: { 204: z.null(), 404: errorResponse } },
  }, async (request, reply) => {
    await deleteChannel(currentUser(request), request.params.channel_id);
    return reply.code(204).send(null);
  });
}
