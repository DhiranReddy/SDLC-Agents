import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { z } from "zod";
import { authenticate, currentUser } from "../auth/middleware.js";
import { downloadArtifact, getEvidence } from "../evidence/service.js";
import { bearer } from "./auth.js";

const params = z.object({ run_id: z.string().uuid() });

export async function evidenceRoutes(fastify: FastifyInstance): Promise<void> {
  const app = fastify.withTypeProvider<ZodTypeProvider>();
  app.get("/runs/:run_id/evidence", {
    preHandler: authenticate,
    schema: { tags: ["Execution evidence"], security: bearer, params,
      querystring: z.object({ download: z.enum(["true", "false"]).optional() }),
      summary: "Bounded chronological run evidence and artifact metadata" },
  }, async (request, reply) => {
    const evidence = await getEvidence(currentUser(request).org_id, request.params.run_id);
    reply.header("Cache-Control", "private, no-store").header("X-Content-Type-Options", "nosniff");
    if (request.query.download === "true") reply.header("Content-Disposition", `attachment; filename="run-evidence-${request.params.run_id}.json"`);
    return evidence;
  });
  app.get("/runs/:run_id/evidence/artifacts/:artifact_id", {
    preHandler: authenticate,
    schema: { tags: ["Execution evidence"], security: bearer, params: params.extend({ artifact_id: z.string().uuid() }),
      summary: "Download a current-commit artifact" },
  }, async (request, reply) => {
    const artifact = await downloadArtifact(currentUser(request).org_id, request.params.run_id, request.params.artifact_id);
    const filename = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/.test(artifact.name) && !artifact.name.includes("..") ? artifact.name : "artifact";
    return reply.type(artifact.mime_type === "image/png" ? "image/png" : "application/json")
      .header("Content-Disposition", `attachment; filename="${filename}"`)
      .header("Cache-Control", "private, no-store")
      .header("X-Content-Type-Options", "nosniff")
      .header("Content-Security-Policy", "default-src 'none'; sandbox")
      .send(artifact.content);
  });
}
