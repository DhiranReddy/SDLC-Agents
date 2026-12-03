import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { authenticate, currentUser } from "../auth/middleware.js";
import { connectAnthropic, disconnectAnthropic } from "../model-connections.js";
import { bearer, errorResponse } from "./auth.js";

export async function modelConnectionRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.put(
    "/model-connections/anthropic",
    {
      preHandler: authenticate,
      schema: {
        tags: ["Model connections"],
        summary: "Connect a user's Anthropic API key",
        description: "Validates the key by listing active Anthropic API models, then stores it encrypted for this user.",
        security: bearer,
        body: z.object({ api_key: z.string().trim().min(1).max(512) }),
        response: {
          200: z.object({ connected: z.literal(true), model_count: z.number().int().positive() }),
          400: errorResponse,
          401: errorResponse,
          502: errorResponse,
        },
      },
    },
    async (request) => ({
      connected: true as const,
      model_count: await connectAnthropic(currentUser(request), request.body.api_key),
    }),
  );

  app.delete(
    "/model-connections/anthropic",
    {
      preHandler: authenticate,
      schema: {
        tags: ["Model connections"],
        summary: "Disconnect the user's Anthropic API key",
        security: bearer,
        response: { 204: z.null(), 401: errorResponse, 404: errorResponse },
      },
    },
    async (_request, reply) => {
      await disconnectAnthropic(currentUser(_request));
      return reply.code(204).send(null);
    },
  );
}
