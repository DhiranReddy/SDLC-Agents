import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { currentUser, requireRole } from "../auth/middleware.js";
import { settings } from "../config.js";
import { AppError } from "../errors.js";
import { adminRoles } from "../models.js";
import {
  cancelTelegramPairing, confirmTelegramPairing, finishSlackConnection, notificationConnectionStatus,
  receiveTelegramUpdate, startNotificationConnection, telegramPairingStatus, telegramUpdateSchema,
} from "../notifications/connections.js";
import { notificationEvents } from "../notifications/message.js";
import { bearer } from "./auth.js";

export async function notificationConnectionRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();
  const guard = requireRole(adminRoles);
  const common = { tags: ["Notifications"], security: bearer };
  const pairingParams = z.object({ id: z.string().uuid() });

  app.get("/notification-connections/status", { preHandler: guard, schema: { ...common, summary: "Available notification connection methods" } },
    async () => notificationConnectionStatus());

  app.post("/notification-connections/:provider/start", {
    preHandler: guard,
    schema: {
      ...common, summary: "Start Slack authorization or private Telegram pairing",
      params: z.object({ provider: z.enum(["slack", "telegram"]) }),
      body: z.object({
        name: z.string().trim().min(1).max(200),
        project_id: z.string().uuid().nullable().optional(),
        events: z.array(z.enum(notificationEvents)).min(1),
      }),
    },
  }, async (request) => startNotificationConnection(currentUser(request), request.params.provider, request.body));

  app.get("/notification-connections/slack/callback", {
    schema: {
      tags: ["Notifications"], summary: "Complete Slack authorization",
      querystring: z.object({ state: z.string().min(1).max(128), code: z.string().max(2000).optional(), error: z.string().max(200).optional() }),
    },
  }, async (request, reply) => {
    const redirect = new URL("/integrations", settings.APP_FRONTEND_URL);
    try {
      await finishSlackConnection(request.query.state, request.query.code, Boolean(request.query.error));
      redirect.searchParams.set("connected", "Slack");
    } catch (error) {
      request.log.warn({ err: error }, "Slack notification connection failed");
      redirect.searchParams.set("connection_error", error instanceof AppError && error.statusCode < 500
        ? error.message : "Slack connection failed. Check the app configuration and try again.");
    }
    return reply.redirect(redirect.href);
  });

  app.get("/notification-connections/telegram/:id", {
    preHandler: guard, schema: { ...common, summary: "Check private Telegram pairing", params: pairingParams },
  }, async (request) => telegramPairingStatus(currentUser(request), request.params.id));

  app.post("/notification-connections/telegram/:id/confirm", {
    preHandler: guard, schema: { ...common, summary: "Confirm the paired Telegram chat", params: pairingParams },
  }, async (request, reply) => reply.code(201).send(await confirmTelegramPairing(currentUser(request), request.params.id)));

  app.delete("/notification-connections/telegram/:id", {
    preHandler: guard, schema: { ...common, summary: "Cancel Telegram pairing", params: pairingParams, response: { 204: z.null() } },
  }, async (request, reply) => {
    await cancelTelegramPairing(currentUser(request), request.params.id);
    return reply.code(204).send(null);
  });

  app.post("/notification-connections/telegram/webhook", {
    bodyLimit: 64 * 1024,
    schema: { tags: ["Notifications"], summary: "Telegram bot pairing webhook", hide: true, body: telegramUpdateSchema },
  }, async (request) => receiveTelegramUpdate(
    typeof request.headers["x-telegram-bot-api-secret-token"] === "string" ? request.headers["x-telegram-bot-api-secret-token"] : undefined,
    request.body,
  ));
}
