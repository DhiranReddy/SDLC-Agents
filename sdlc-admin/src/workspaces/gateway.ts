import Fastify from "fastify";
import cookie from "@fastify/cookie";
import { z } from "zod";
import { settings } from "../config.js";
import { AppError } from "../errors.js";
import { authorizePreview, previewEngine, previewOrigin, resourcePath } from "./service.js";
import type { PreviewEngine } from "./docker-preview.js";

export function buildPreviewGateway(runtime: PreviewEngine = previewEngine) {
  const gateway = Fastify({ logger: false, bodyLimit: 1024, requestTimeout: 15_000, connectionTimeout: 15_000, trustProxy: false });
  gateway.register(cookie);
  const active = new Map<string, number>();
  gateway.setErrorHandler((error, _request, reply) => {
    const status = error instanceof AppError ? error.statusCode : 502;
    return reply.code(status).header("Cache-Control", "no-store").header("X-Content-Type-Options", "nosniff")
      .send({ detail: error instanceof AppError ? error.message : "Private preview gateway failed; retry or restart the preview" });
  });
  gateway.all("/*", async (request, reply) => {
    if (request.method !== "GET" && request.method !== "HEAD") throw new AppError(405, "Previews are read-only; only GET and HEAD are supported");
    const previewId = z.string().uuid().safeParse(request.hostname.split(".")[0]);
    if (!previewId.success) throw new AppError(404, "Unknown preview origin");
    const origin = new URL(previewOrigin(previewId.data));
    if (request.headers.host?.toLowerCase() !== origin.host.toLowerCase()) throw new AppError(403, "Unexpected preview host");
    const url = new URL(request.url, origin);
    const cookieName = origin.protocol === "https:" ? "__Host-workspace-preview" : "workspace_preview";
    reply.headers({
      "Cache-Control": "no-store, private", "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer", "Cross-Origin-Opener-Policy": "same-origin",
      "Content-Security-Policy": `default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors ${new URL(settings.APP_FRONTEND_URL).origin}; base-uri 'self'; form-action 'none'; object-src 'none'; worker-src 'none'`,
    });
    const ticket = url.searchParams.get("__workspace_ticket");
    if (ticket) {
      if (url.searchParams.getAll("__workspace_ticket").length !== 1) throw new AppError(403, "Invalid preview ticket");
      await authorizePreview(previewId.data, ticket, true);
      reply.setCookie(cookieName, ticket, { path: "/", httpOnly: true, secure: origin.protocol === "https:", sameSite: "lax", maxAge: 300 });
      url.searchParams.delete("__workspace_ticket");
      return reply.code(303).header("Location", resourcePath(url.pathname + url.search)).send();
    }
    const row = await authorizePreview(previewId.data, request.cookies[cookieName] ?? "", false);
    if (!row.container_id) throw new AppError(409, "Preview has no execution container");
    const count = active.get(row.id) ?? 0;
    if (count >= 8) throw new AppError(429, "Too many concurrent preview requests");
    active.set(row.id, count + 1);
    try {
      const response = await runtime.request(row.container_id, row.id, row.port, resourcePath(url.pathname + url.search), request.method);
      if (response.location) {
        const destination = new URL(response.location, `http://127.0.0.1:${row.port}`);
        if (destination.origin !== `http://127.0.0.1:${row.port}`) throw new AppError(502, "External preview redirects are blocked");
        reply.header("Location", resourcePath(destination.pathname + destination.search + destination.hash));
      }
      return reply.code(response.status).type(response.type).send(request.method === "HEAD" ? undefined : Buffer.from(response.body, "base64"));
    } finally {
      const remaining = (active.get(row.id) ?? 1) - 1;
      if (remaining) active.set(row.id, remaining); else active.delete(row.id);
    }
  });
  return gateway;
}
