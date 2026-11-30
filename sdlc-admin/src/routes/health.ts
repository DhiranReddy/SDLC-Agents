import type { FastifyInstance } from "fastify";
import { pool } from "../db.js";
import { operatorRoutes } from "../observability/routes.js";

export async function healthRoutes(app: FastifyInstance): Promise<void> {
  app.get("/health", { schema: { tags: ["Health"], summary: "Liveness and database check" } }, async (_request, reply) => {
    try {
      await pool.query("SELECT 1");
      return { status: "ok", database: "ok" };
    } catch {
      return reply.code(503).send({ status: "degraded", database: "unavailable" });
    }
  });
  // Prometheus metrics and the dead-letter job API (token-protected, see operatorAccess).
  await app.register(operatorRoutes);
}
