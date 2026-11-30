import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { authenticate, currentUser, requireRole } from "../auth/middleware.js";
import { chatUpdates, createChatSession, deleteChatSession, listChatSessions, listMessages, sendMessage } from "../chat/service.js";
import { developerRoles } from "../models.js";
import { bearer, errorResponse } from "./auth.js";

const TAG = "Chat";
const sessionOut = z.object({
  id: z.string().uuid(),
  title: z.string(),
  project_id: z.string().uuid().nullable(),
  ticket_id: z.string().uuid().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});
const messageOut = z.object({
  id: z.number(),
  role: z.string(),
  content: z.string().describe("Markdown"),
  run_id: z.string().uuid().nullable(),
  created_at: z.string(),
});
const sessionParams = z.object({ session_id: z.string().uuid() });

export async function chatRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.post("/chat/sessions", {
    preHandler: requireRole(developerRoles),
    schema: {
      tags: [TAG],
      summary: "Open a chat with the agent (returns its greeting)",
      security: bearer,
      response: { 201: z.object({ session: sessionOut, messages: z.array(messageOut) }) },
    },
  }, async (request, reply) => reply.code(201).send(await createChatSession(currentUser(request))));

  app.get("/chat/sessions", {
    preHandler: authenticate,
    schema: {
      tags: [TAG],
      summary: "Chat history (searchable)",
      security: bearer,
      querystring: z.object({ search: z.string().max(200).optional() }),
      response: { 200: z.object({ items: z.array(sessionOut) }) },
    },
  }, async (request) => ({ items: await listChatSessions(currentUser(request), request.query.search) }));

  app.get("/chat/sessions/:session_id/messages", {
    preHandler: authenticate,
    schema: {
      tags: [TAG],
      summary: "Messages in a chat",
      security: bearer,
      params: sessionParams,
      querystring: z.object({ after_id: z.coerce.number().int().min(0).default(0) }),
      response: { 200: z.object({ items: z.array(messageOut) }), 404: errorResponse },
    },
  }, async (request) => ({ items: await listMessages(currentUser(request), request.params.session_id, request.query.after_id) }));

  app.post("/chat/sessions/:session_id/messages", {
    preHandler: requireRole(developerRoles),
    schema: {
      tags: [TAG],
      summary: "Send a message, e.g. \"7325\", \"fix it\", \"Payments Service\", \"raise PR\"",
      description: "The agent replies after acting through its MCP tools (fetch ticket, start fix, raise PR...). Fix progress arrives afterwards on the stream.",
      security: bearer,
      params: sessionParams,
      body: z.object({ content: z.string().trim().min(1).max(8000) }),
      response: { 200: z.object({ items: z.array(messageOut).describe("The user's message and the agent's reply") }), 404: errorResponse, 409: errorResponse },
    },
  }, async (request) => ({ items: await sendMessage(currentUser(request), request.params.session_id, request.body.content) }));

  app.delete("/chat/sessions/:session_id", {
    preHandler: authenticate,
    schema: { tags: [TAG], summary: "Delete a chat", security: bearer, params: sessionParams, response: { 204: z.null(), 404: errorResponse } },
  }, async (request, reply) => {
    await deleteChatSession(currentUser(request), request.params.session_id);
    return reply.code(204).send(null);
  });

  app.get("/chat/sessions/:session_id/stream", {
    preHandler: authenticate,
    schema: {
      tags: [TAG],
      summary: "Live updates (Server-Sent Events)",
      description: "Streams `message` events (new chat messages) and `progress` events (fix run steps). Send the bearer token in the Authorization header (use a fetch-based EventSource). Resume with ?after_message=&after_event=.",
      security: bearer,
      params: sessionParams,
      querystring: z.object({
        after_message: z.coerce.number().int().min(0).default(0),
        after_event: z.coerce.number().int().min(0).default(0),
      }),
    },
  }, async (request, reply) => {
    const user = currentUser(request);
    let afterMessage = request.query.after_message;
    let afterEvent = request.query.after_event;
    await chatUpdates(user, request.params.session_id, afterMessage, afterEvent);
    reply.hijack();
    // Hijacking bypasses Fastify's header handling; forward what hooks (CORS, security headers) already set.
    const pending = Object.fromEntries(Object.entries(reply.getHeaders()).filter(([, value]) => value !== undefined)) as Record<string, string | number | string[]>;
    reply.raw.writeHead(200, {
      ...pending,
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    let closed = false;
    request.raw.on("close", () => {
      closed = true;
    });
    let idle = 0;
    while (!closed) {
      try {
        const updates = await chatUpdates(user, request.params.session_id, afterMessage, afterEvent);
        for (const message of updates.messages) {
          afterMessage = message.id;
          reply.raw.write(`event: message\nid: m${message.id}\ndata: ${JSON.stringify(message)}\n\n`);
        }
        for (const event of updates.events) {
          afterEvent = event.id;
          reply.raw.write(`event: progress\nid: e${event.id}\ndata: ${JSON.stringify(event)}\n\n`);
        }
        idle = updates.messages.length || updates.events.length ? 0 : idle + 1;
        if (idle >= 15) {
          idle = 0;
          reply.raw.write(": keepalive\n\n");
        }
      } catch (error) {
        request.log.warn({ err: error }, "chat stream poll failed");
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    reply.raw.end();
  });
}
