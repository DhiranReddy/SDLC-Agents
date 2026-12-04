import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { authenticate, currentUser, requireRole } from "../auth/middleware.js";
import { adminRoles } from "../models.js";
import { notificationEvents } from "../notifications/message.js";
import { channelKinds } from "../notifications/senders.js";
import {
  createChannel,
  deleteChannel,
  listChannels,
  listInbox,
  markInboxRead,
  notificationPreferences,
  testChannel,
  updateNotificationPreferences,
  updateChannel,
  unreadInboxCount,
} from "../notifications/service.js";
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
  connection_method: z.enum(["manual", "slack_oauth", "telegram_pairing"]),
  destination: z.string().nullable(),
  last_tested_at: z.string().nullable(),
  last_error: z.string().nullable(),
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

  app.get("/notifications/inbox", {
    preHandler: authenticate,
    schema: {
      tags: [TAG],
      summary: "List the current user's in-app run notifications",
      security: bearer,
      querystring: z.object({ before_id: z.string().regex(/^\d+$/).optional(), limit: z.coerce.number().int().min(1).max(100).default(50) }),
      response: {
        200: z.object({
          items: z.array(z.object({
            id: z.string(),
            run_id: z.string().uuid(),
            org_id: z.string().uuid(),
            event: z.enum(notificationEvents),
            project: z.string(),
            ticket_id: z.string(),
            ticket_title: z.string(),
            created_at: z.string(),
            read_at: z.string().nullable(),
          })),
          unread: z.number(),
        }),
      },
    },
  }, async (request) => {
    const user = currentUser(request);
    const items = await listInbox(user, request.query.before_id, request.query.limit);
    return { items, unread: await unreadInboxCount(user) };
  });

  app.get("/notifications/preferences", {
    preHandler: authenticate,
    schema: {
      tags: [TAG],
      summary: "Get in-app notification preferences",
      security: bearer,
      response: { 200: z.object({ items: z.array(z.object({ event: z.enum(notificationEvents), enabled: z.boolean() })) }) },
    },
  }, async (request) => ({ items: await notificationPreferences(currentUser(request).id) }));

  app.put("/notifications/preferences", {
    preHandler: authenticate,
    schema: {
      tags: [TAG],
      summary: "Replace in-app notification preferences",
      security: bearer,
      body: z.object({ enabled_events: z.array(z.enum(notificationEvents)) }),
      response: { 200: z.object({ items: z.array(z.object({ event: z.enum(notificationEvents), enabled: z.boolean() })) }) },
    },
  }, async (request) => ({ items: await updateNotificationPreferences(currentUser(request), request.body.enabled_events) }));

  app.patch("/notifications/inbox/:notification_id/read", {
    preHandler: authenticate,
    schema: {
      tags: [TAG],
      summary: "Mark one in-app notification as read",
      security: bearer,
      params: z.object({ notification_id: z.string().regex(/^\d+$/) }),
      response: { 204: z.null() },
    },
  }, async (request, reply) => {
    await markInboxRead(currentUser(request), request.params.notification_id);
    return reply.code(204).send(null);
  });

  app.post("/notifications/inbox/read-all", {
    preHandler: authenticate,
    schema: { tags: [TAG], summary: "Mark all in-app notifications as read", security: bearer, response: { 204: z.null() } },
  }, async (request, reply) => {
    await markInboxRead(currentUser(request));
    return reply.code(204).send(null);
  });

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

  app.patch("/notification-channels/:channel_id", {
    preHandler: requireRole(adminRoles),
    schema: {
      tags: [TAG], summary: "Update destination preferences", security: bearer, params: channelParams,
      body: z.object({
        name: z.string().trim().min(1).max(200),
        project_id: z.string().uuid().nullable(),
        events: z.array(z.enum(notificationEvents)).min(1),
        is_enabled: z.boolean(),
      }),
      response: { 200: channelOut, 404: errorResponse },
    },
  }, async (request) => updateChannel(currentUser(request), request.params.channel_id, request.body));
}
