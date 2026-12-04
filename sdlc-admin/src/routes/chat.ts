import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { authenticate, currentUser, requireRole } from "../auth/middleware.js";
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_MESSAGE } from "../chat/attachments.js";
import {
  chatUpdates, createChatSession, decidePlan, deleteAttachment, deleteChatSession, getAttachment, listChatSessions, listMessages,
  sendMessage, setChatPinned, startTurn, uploadAttachment,
} from "../chat/service.js";
import { chatModelsForUser, PLATFORM_SERVER, TOOL_GROUPS } from "../chat/options.js";
import { sseFrame } from "../chat/sse.js";
import { settings } from "../config.js";
import { AppError } from "../errors.js";
import { listMcpServers } from "../mcp-servers/service.js";
import { assertWithinBudget } from "../usage/service.js";
import { memberRoles } from "../models.js";
import { bearer, errorResponse } from "./auth.js";

const TAG = "Chat";
const sessionOut = z.object({
  id: z.string().uuid(),
  user_id: z.string().uuid(),
  is_read_only: z.boolean(),
  title: z.string(),
  project_id: z.string().uuid().nullable(),
  ticket_id: z.string().uuid().nullable(),
  is_pinned: z.boolean(),
  created_at: z.string(),
  updated_at: z.string(),
});
const attachmentOut = z.object({ id: z.string().uuid(), file_name: z.string(), mime_type: z.string(), size_bytes: z.number() });
const messageOut = z.object({
  id: z.number(),
  role: z.string(),
  content: z.string().describe("Markdown"),
  run_id: z.string().uuid().nullable(),
  model: z.string().nullable().describe("Model that wrote an assistant reply"),
  kind: z.enum(["text", "plan"]).describe("plan: a fix plan awaiting approval; see data"),
  data: z.record(z.string(), z.unknown()).nullable().describe("Plan details, tool_calls, pull_request ({run_id, branch, base_branch, manual_url?, revision?}), or push_approval ({run_id, revision, base_branch}) awaiting review and explicit confirmation in chat"),
  input_tokens: z.number(),
  output_tokens: z.number(),
  attachments: z.array(attachmentOut),
  created_at: z.string(),
});
const sessionParams = z.object({ session_id: z.string().uuid() });
const sendBody = z.object({
  content: z.string().trim().min(1).max(8000),
  model: z.string().max(100).optional().describe("One of GET /chat/options models; defaults to the server default"),
  tool_groups: z.array(z.string().max(40)).max(20).optional().describe("Enabled tool groups from GET /chat/options; omitted enables all"),
  mcp_servers: z.array(z.string().uuid()).max(50).optional().describe("Enabled external MCP server ids (GET /chat/options, external: true) to include; omitted includes all"),
  project_id: z.string().uuid().nullable().optional().describe("Project to focus the conversation on; null clears it"),
  attachment_ids: z.array(z.string().uuid()).max(MAX_ATTACHMENTS_PER_MESSAGE).optional().describe("Files uploaded with POST .../attachments"),
});

/** Hijacking bypasses Fastify's header handling; forward what hooks (CORS, security headers) already set. */
function pendingHeaders(headers: Record<string, unknown>): Record<string, string | number | string[]> {
  return Object.fromEntries(Object.entries(headers).filter(([, value]) => value !== undefined)) as Record<string, string | number | string[]>;
}

const sseHeaders = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
};

export async function chatRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.post("/chat/sessions", {
    preHandler: requireRole(memberRoles),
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

  app.put("/chat/sessions/:session_id/pin", {
    preHandler: authenticate,
    schema: {
      tags: [TAG],
      summary: "Pin or unpin your chat",
      security: bearer,
      params: sessionParams,
      body: z.object({ pinned: z.boolean() }),
      response: { 200: sessionOut, 404: errorResponse },
    },
  }, async (request) => setChatPinned(currentUser(request), request.params.session_id, request.body.pinned));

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
    preHandler: requireRole(memberRoles),
    schema: {
      tags: [TAG],
      summary: "Send a message, e.g. \"7325\", \"fix it\", \"Payments Service\", \"raise PR\"",
      description: "The agent replies after acting through its MCP tools (fetch ticket, start fix, prepare PR approval...). Fix progress arrives afterwards on the stream.",
      security: bearer,
      params: sessionParams,
      body: sendBody,
      response: { 200: z.object({ items: z.array(messageOut).describe("The user's message and the agent's reply") }), 400: errorResponse, 402: errorResponse, 404: errorResponse, 409: errorResponse },
    },
  }, async (request) => {
    const { content, ...options } = request.body;
    await assertWithinBudget(currentUser(request).org_id);
    return { items: await sendMessage(currentUser(request), request.params.session_id, content, options) };
  });

  app.post("/chat/sessions/:session_id/messages/stream", {
    preHandler: requireRole(memberRoles),
    schema: {
      tags: [TAG],
      summary: "Send a message and stream the reply (Server-Sent Events)",
      description: "Same body as POST .../messages. Responds with `user` (the stored message), `delta` ({text}) as the reply is written, "
        + "`tool` ({id, name, label, status: running|done|error, summary}) for each tool call, `plan` (a stored plan message), then `done` "
        + "(the stored reply with data.tool_calls and token usage) or `error` ({message, reply}). Closing the connection stops the agent. "
        + "Validation errors and 409 (a reply is already in progress) are returned as normal JSON before the stream starts.",
      security: bearer,
      params: sessionParams,
      body: sendBody,
      response: { 400: errorResponse, 402: errorResponse, 404: errorResponse, 409: errorResponse },
    },
  }, async (request, reply) => {
    const { content, ...options } = request.body;
    await assertWithinBudget(currentUser(request).org_id);
    const turn = await startTurn(currentUser(request), request.params.session_id, content, options);
    reply.hijack();
    reply.raw.writeHead(200, { ...pendingHeaders(reply.getHeaders()), ...sseHeaders });
    const abort = new AbortController();
    reply.raw.on("close", () => {
      if (!reply.raw.writableFinished) abort.abort();
    });
    const send = (event: string, data: unknown) => {
      if (!reply.raw.destroyed) reply.raw.write(sseFrame(event, data));
    };
    const keepalive = setInterval(() => {
      if (!reply.raw.destroyed) reply.raw.write(": keepalive\n\n");
    }, 15_000);
    try {
      const result = await turn.run({
        signal: abort.signal,
        onUserMessage: (message) => send("user", message),
        onTextDelta: (text) => send("delta", { text }),
        onTool: (event) => send("tool", event),
        onPlan: (message) => send("plan", message),
        log: (error) => request.log.error({ err: error }, "chat turn failed"),
      });
      if (result.error) send("error", { message: result.error, reply: result.assistant_message });
      else send("done", result.assistant_message);
    } catch (error) {
      request.log.error({ err: error }, "chat stream failed");
      send("error", { message: error instanceof AppError ? error.message : "The reply could not be saved. Please try again.", reply: null });
    } finally {
      clearInterval(keepalive);
      reply.raw.end();
    }
  });

  app.post("/chat/sessions/:session_id/attachments", {
    preHandler: requireRole(memberRoles),
    bodyLimit: Math.ceil(MAX_ATTACHMENT_BYTES * 1.4) + 64 * 1024,
    schema: {
      tags: [TAG],
      summary: "Upload a file to send with the next message",
      description: `Images (PNG, JPEG, GIF, WebP) or text files (text/*, JSON, .log, .md, .txt, .csv), at most ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB; up to ${MAX_ATTACHMENTS_PER_MESSAGE} per message. Pass the returned id in attachment_ids when sending.`,
      security: bearer,
      params: sessionParams,
      body: z.object({
        file_name: z.string().trim().min(1).max(255),
        mime_type: z.string().trim().max(100).default(""),
        data_base64: z.string().min(1),
      }),
      response: { 201: attachmentOut, 400: errorResponse, 404: errorResponse },
    },
  }, async (request, reply) => reply.code(201).send(await uploadAttachment(currentUser(request), request.params.session_id, request.body)));

  app.get("/chat/attachments/:attachment_id", {
    preHandler: authenticate,
    schema: {
      tags: [TAG],
      summary: "Download an attachment",
      security: bearer,
      params: z.object({ attachment_id: z.string().uuid() }),
    },
  }, async (request, reply) => {
    const file = await getAttachment(currentUser(request), request.params.attachment_id);
    const disposition = file.mime_type.startsWith("image/") ? "inline" : "attachment";
    return reply
      .header("Content-Type", file.mime_type.startsWith("text/") ? `${file.mime_type}; charset=utf-8` : file.mime_type)
      .header("Content-Disposition", `${disposition}; filename*=UTF-8''${encodeURIComponent(file.file_name)}`)
      .header("X-Content-Type-Options", "nosniff")
      .header("Cache-Control", "private, no-store")
      .send(file.content);
  });

  app.delete("/chat/attachments/:attachment_id", {
    preHandler: requireRole(memberRoles),
    schema: {
      tags: [TAG],
      summary: "Remove an uploaded file that has not been sent",
      security: bearer,
      params: z.object({ attachment_id: z.string().uuid() }),
      response: { 204: z.null(), 404: errorResponse },
    },
  }, async (request, reply) => {
    await deleteAttachment(currentUser(request), request.params.attachment_id);
    return reply.code(204).send(null);
  });

  app.post("/chat/sessions/:session_id/plans/:message_id/decision", {
    preHandler: requireRole(memberRoles),
    schema: {
      tags: [TAG],
      summary: "Approve or reject a fix plan the agent proposed",
      description: "Only a pending plan can be decided. Afterwards send a follow-up message (e.g. \"Approved — start the fix\") so the agent acts on it.",
      security: bearer,
      params: sessionParams.extend({ message_id: z.coerce.number().int().positive() }),
      body: z.object({ decision: z.enum(["approve", "reject"]), note: z.string().trim().max(4000).optional() }),
      response: { 200: messageOut, 404: errorResponse, 409: errorResponse },
    },
  }, async (request) => decidePlan(currentUser(request), request.params.session_id, request.params.message_id, request.body.decision, request.body.note));

  app.get("/chat/options", {
    preHandler: authenticate,
    schema: {
      tags: [TAG],
      summary: "Models and agent tools (MCP) available in chat",
      security: bearer,
      response: {
        200: z.object({
          models: z.array(z.object({ id: z.string(), label: z.string(), is_default: z.boolean(), provider: z.enum(["anthropic", "azure_openai", "openai_compatible", "huggingface", "copilot"]) })),
          model_connections: z.object({
            anthropic: z.object({ connected: z.boolean(), model_count: z.number().int() }),
            github_copilot: z.object({
              connected: z.boolean(),
              account_name: z.string().nullable(),
              model_count: z.number().int(),
              error: z.string().nullable(),
            }),
          }),
          mcp_servers: z.array(z.object({
            id: z.string(),
            label: z.string(),
            description: z.string(),
            external: z.boolean().describe("An organisation-added server; select it with mcp_servers when sending"),
            tools: z.array(z.string()).optional().describe("External servers: tool names found on the last connection"),
            tool_groups: z.array(z.object({ id: z.string(), label: z.string(), description: z.string(), tools: z.array(z.string()) })),
          })),
          external_mcp_url: z.string().describe("Streamable HTTP endpoint for external MCP clients"),
        }),
      },
    },
  }, async (request) => {
    const user = currentUser(request);
    const [available, mcpServers] = await Promise.all([
      chatModelsForUser(user.id),
      listMcpServers(user.org_id, true),
    ]);
    return {
      models: available.models,
      model_connections: available.connections,
      mcp_servers: [
        { ...PLATFORM_SERVER, external: false, tool_groups: TOOL_GROUPS },
        ...mcpServers.map((server) => ({
          id: server.id,
          label: server.name,
          description: `External MCP server · ${server.host}`,
          external: true,
          tools: server.tools,
          tool_groups: [{ id: `mcp:${server.id}`, label: server.name, description: `Tools from ${server.host}`, tools: server.tools }],
        })),
      ],
      external_mcp_url: `${settings.APP_PUBLIC_URL}/mcp`,
    };
  });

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
    reply.raw.writeHead(200, { ...pendingHeaders(reply.getHeaders()), ...sseHeaders });
    let closed = false;
    request.raw.on("close", () => {
      closed = true;
    });
    let idle = 0;
    while (!closed) {
      try {
        await authenticate(request);
        const active = currentUser(request);
        if (active.org_id !== user.org_id) {
          reply.raw.write(sseFrame("error", { message: "The selected team changed; reopen this conversation in its team" }));
          break;
        }
        const updates = await chatUpdates(active, request.params.session_id, afterMessage, afterEvent);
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
        if (error instanceof AppError && [401, 403, 404].includes(error.statusCode)) {
          reply.raw.write(sseFrame("error", { message: error.message }));
          break;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    reply.raw.end();
  });
}
