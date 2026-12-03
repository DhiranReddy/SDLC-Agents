import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { authenticate, currentUser } from "../auth/middleware.js";
import { hitRateLimit } from "../auth/rate-limit.js";
import { safeLogText, safeUrl } from "../observability/redact.js";
import { bearer, errorResponse } from "./auth.js";

export async function clientErrorRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();
  app.post(
    "/client-errors",
    {
      preHandler: authenticate,
      bodyLimit: 24 * 1024,
      schema: {
        tags: ["Observability"],
        summary: "Report a bounded browser failure from the signed-in account",
        security: bearer,
        body: z
          .object({
            error_id: z.string().uuid(),
            event: z.enum(["browser.error", "browser.unhandled_rejection", "browser.boundary"]),
            message: z.string().min(1).max(2000),
            stack: z.string().max(8000).optional(),
            path: z.string().startsWith("/").max(1000),
            request_id: z
              .string()
              .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/)
              .optional(),
            error_code: z
              .string()
              .regex(/^[A-Z][A-Z0-9_]{0,79}$/)
              .optional(),
          })
          .strict(),
        response: {
          202: z.object({ error_id: z.string().uuid(), request_id: z.string() }),
          401: errorResponse,
          429: errorResponse,
        },
      },
    },
    async (request, reply) => {
      const user = currentUser(request);
      const wait = await hitRateLimit(`client-errors:${user.id}`, 30, 60_000);
      if (wait)
        return reply.code(429).header("Retry-After", String(wait)).send({
          detail: "Too many browser error reports; try again later.",
          code: "RATE_LIMITED",
          request_id: request.id,
        });
      request.log.warn(
        {
          event: "client.error.reported",
          source: "browser",
          client_event: request.body.event,
          error_id: request.body.error_id,
          related_request_id: request.body.request_id,
          error_code: request.body.error_code ?? "BROWSER_ERROR",
          user_id: user.id,
          team_id: user.org_id,
          path: safeUrl(request.body.path),
          err: {
            type: "BrowserError",
            message: safeLogText(request.body.message, 2000),
            stack: request.body.stack ? safeLogText(request.body.stack) : undefined,
          },
        },
        "Client reported a browser failure",
      );
      return reply.code(202).send({ error_id: request.body.error_id, request_id: request.id });
    },
  );
}
