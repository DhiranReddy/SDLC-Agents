import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { authenticate, currentUser } from "../auth/middleware.js";
import { searchInputSchema, searchResultSchema } from "../intelligence/schemas.js";
import { searchRunIndex } from "../intelligence/service.js";
import { bearer, errorResponse } from "./auth.js";

export async function intelligenceRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();
  app.get("/runs/:run_id/intelligence", {
    preHandler: authenticate,
    schema: {
      tags: ["Repository intelligence"], security: bearer,
      params: z.object({ run_id: z.string().uuid() }), querystring: searchInputSchema,
      response: { 200: searchResultSchema, 400: errorResponse, 401: errorResponse, 404: errorResponse },
    },
  }, (request) => searchRunIndex(currentUser(request), request.params.run_id, request.query));
}
