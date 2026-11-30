import type { FastifyInstance } from "fastify";
import { settings } from "../config.js";
import { databasePing, redisPing } from "../events.js";

export async function healthRoutes(app: FastifyInstance): Promise<void> {
  app.get("/health", async () => {
    const checks: Record<string, string> = {};
    for (const [name, check] of [["postgres", databasePing], ["redis", redisPing]] as const) {
      try {
        await check();
        checks[name] = "ok";
      } catch (error) {
        checks[name] = `error: ${error instanceof Error ? error.name : "UnknownError"}`;
      }
    }
    return {
      status: Object.values(checks).every((value) => value === "ok") ? "ok" : "degraded",
      environment: settings.ENVIRONMENT,
      version: "0.1.0",
      checks,
    };
  });
}
