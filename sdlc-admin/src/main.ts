import Fastify, { type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import { z } from "zod";
import { fileURLToPath } from "node:url";
import { settings } from "./config.js";
import { pool } from "./db.js";
import { closeRedis } from "./events.js";
import { githubRoutes } from "./routes/github.js";
import { healthRoutes } from "./routes/health.js";
import { projectRoutes } from "./routes/projects.js";
import { runRoutes } from "./routes/runs.js";

declare module "fastify" {
  interface FastifyRequest {
    rawBody?: Buffer;
  }
}

export function buildApp() {
  const app = Fastify({
    logger: { level: settings.LOG_LEVEL },
    bodyLimit: 2 * 1024 * 1024,
  });

  app.addContentTypeParser(
    "application/json",
    { parseAs: "buffer" },
    (request: FastifyRequest, body: Buffer, done) => {
      request.rawBody = Buffer.from(body);
      try {
        done(null, body.length ? JSON.parse(body.toString("utf8")) : undefined);
      } catch (error) {
        done(error as Error);
      }
    },
  );
  app.register(cors, {
    origin: settings.CORS_ORIGINS,
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "X-Dev-User", "Last-Event-ID"],
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof z.ZodError) {
      return reply.code(422).send({ detail: error.issues });
    }
    request.log.error({ err: error }, "request failed");
    const statusCode = error instanceof Error && "statusCode" in error &&
      typeof error.statusCode === "number" && error.statusCode >= 400 && error.statusCode < 600
      ? error.statusCode
      : 500;
    return reply.code(statusCode).send({
      detail: statusCode === 500 ? "Internal server error" : error instanceof Error ? error.message : String(error),
    });
  });
  app.setNotFoundHandler((_request, reply) => reply.code(404).send({ detail: "Not found" }));

  app.get("/", async () => ({ service: "agentic-sdlc-api", health: "/health" }));
  app.register(healthRoutes);
  app.register(githubRoutes);
  app.register(projectRoutes);
  app.register(runRoutes);
  app.addHook("onClose", async () => {
    await closeRedis();
    await pool.end();
  });
  return app;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const app = buildApp();
  try {
    await app.listen({ host: settings.API_HOST, port: settings.API_PORT });
    app.log.info({ environment: settings.ENVIRONMENT }, "API started");
    if (settings.ENVIRONMENT === "development") {
      app.log.warn("development auth stub is active — requests are trusted via X-Dev-User");
    }
  } catch (error) {
    app.log.error(error);
    await app.close();
    process.exitCode = 1;
  }
}
