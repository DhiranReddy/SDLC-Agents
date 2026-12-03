import Fastify, { type FastifyRequest } from "fastify";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import {
  hasZodFastifySchemaValidationErrors,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from "fastify-type-provider-zod";
import { z } from "zod";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { missingSecrets, SECRETS_FILE, secretsFileFound, settings } from "./config.js";
import { pool } from "./db.js";
import { startWorker } from "./jobs/queue.js";
import { runMigrations } from "./migrate.js";
import { observability, requestIdOptions } from "./observability/http.js";
import { keyRing } from "./secrets.js";
import { allowedOrigins, corsProblems, registerSecurityHeaders } from "./security-headers.js";
import { authRoutes } from "./routes/auth.js";
import { chatRoutes } from "./routes/chat.js";
import { connectionRoutes } from "./routes/connections.js";
import { githubAppRoutes } from "./routes/github-app.js";
import { modelConnectionRoutes } from "./routes/model-connections.js";
import { healthRoutes } from "./routes/health.js";
import { lifecycleRoutes } from "./routes/lifecycle.js";
import { deliveryRoutes } from "./routes/delivery.js";
import { mcpRoutes } from "./routes/mcp.js";
import { mcpServerRoutes } from "./routes/mcp-servers.js";
import { notificationRoutes } from "./routes/notifications.js";
import { projectRoutes } from "./routes/projects.js";
import { productionRoutes } from "./routes/production.js";
import { qualityRoutes } from "./routes/quality.js";
import { monitoringRoutes } from "./routes/monitoring.js";
import { runRoutes } from "./routes/runs.js";
import { workspaceRoutes } from "./routes/workspaces.js";
import { evidenceRoutes } from "./routes/evidence.js";
import { intelligenceRoutes } from "./routes/intelligence.js";
import { buildPreviewGateway } from "./workspaces/gateway.js";
import { cleanupPreviews, previewOrigin } from "./workspaces/service.js";
import { teamRoutes } from "./routes/team.js";
import { ticketAutomationRoutes } from "./routes/ticket-automation.js";
import { usageRoutes } from "./routes/usage.js";
import { webhookRoutes } from "./routes/webhooks.js";
// Registers the fix_run and notify job handlers.
import "./runs/pipeline.js";
import "./notifications/service.js";

declare module "fastify" {
  interface FastifyRequest {
    rawBody?: Buffer;
  }
}

export function buildApp() {
  const app = Fastify({
    logger: {
      level: settings.LOG_LEVEL,
      redact: ["req.headers.authorization", "req.headers.cookie", "res.headers['set-cookie']"],
    },
    bodyLimit: settings.API_BODY_LIMIT_KB * 1024,
    trustProxy: settings.ENVIRONMENT !== "development",
    ...requestIdOptions,
  });
  app.register(observability);

  // Raw bytes are kept so webhook signatures can be verified against the exact body.
  app.addContentTypeParser("application/json", { parseAs: "buffer" }, (request: FastifyRequest, body: Buffer, done) => {
    request.rawBody = Buffer.from(body);
    try {
      done(null, body.length ? JSON.parse(body.toString("utf8")) : undefined);
    } catch (error) {
      done(Object.assign(error as Error, { statusCode: 400 }));
    }
  });
  app.register(cookie);
  app.register(cors, {
    origin: allowedOrigins(settings.ENVIRONMENT, settings.CORS_ORIGINS),
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "Last-Event-ID", "Mcp-Protocol-Version", "Mcp-Session-Id"],
  });
  registerSecurityHeaders(app, settings.ENVIRONMENT);

  // Routes that declare Zod schemas are validated, serialized and documented from those schemas.
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  if (settings.ENVIRONMENT !== "production") {
    app.register(swagger, {
      openapi: {
        info: {
          title: "SDLC Agent API",
          version: "1.0.0",
          description: "AI bug-fixing agent. Sign in with Google (GET /auth/google/login) — or POST /auth/dev-login in development — "
            + "then click Authorize and paste the access_token.",
        },
        components: { securitySchemes: { bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" } } },
      },
      transform: jsonSchemaTransform,
    });
    app.register(swaggerUi, { routePrefix: "/docs" });
  }

  app.setErrorHandler((error, request, reply) => {
    if (hasZodFastifySchemaValidationErrors(error)) {
      return reply.code(422).send({
        detail: error.validation.map((issue) => ({ path: `${error.validationContext ?? ""}${issue.instancePath}`, message: issue.message })),
      });
    }
    if (error instanceof z.ZodError) return reply.code(422).send({ detail: error.issues });
    const statusCode = error instanceof Error && "statusCode" in error && typeof error.statusCode === "number" &&
      error.statusCode >= 400 && error.statusCode < 600 ? error.statusCode : 500;
    if (statusCode >= 500) request.log.error({ err: error }, "request failed");
    else request.log.info({ err: { message: error instanceof Error ? error.message : String(error) }, statusCode }, "request rejected");
    return reply.code(statusCode).send({
      detail: statusCode === 500 ? "Internal server error" : error instanceof Error ? error.message : String(error),
    });
  });
  app.setNotFoundHandler((_request, reply) => reply.code(404).send({ detail: "Not found" }));

  app.register(healthRoutes);
  app.register(authRoutes);
  app.register(connectionRoutes);
  app.register(githubAppRoutes);
  app.register(modelConnectionRoutes);
  app.register(projectRoutes);
  app.register(chatRoutes);
  app.register(runRoutes);
  app.register(workspaceRoutes);
  app.register(evidenceRoutes);
  app.register(intelligenceRoutes);
  app.register(lifecycleRoutes);
  app.register(deliveryRoutes);
  app.register(productionRoutes);
  app.register(qualityRoutes);
  app.register(monitoringRoutes);
  app.register(notificationRoutes);
  app.register(webhookRoutes);
  app.register(ticketAutomationRoutes);
  app.register(mcpRoutes);
  app.register(teamRoutes);
  app.register(usageRoutes);
  app.register(mcpServerRoutes);
  app.addHook("onClose", async () => {
    await pool.end();
  });
  return app;
}

/** Refuses to start with unfilled placeholders, or without the keys that protect stored tokens and sessions. */
export function startupProblems(): string[] {
  const problems: string[] = [];
  if (settings.WORKSPACE_PREVIEW_ORIGIN) {
    try { previewOrigin("00000000-0000-4000-8000-000000000001"); }
    catch (error) { problems.push(error instanceof Error ? error.message : String(error)); }
    if (settings.WORKSPACE_PREVIEW_PORT === settings.API_PORT) problems.push("Preview gateway and API must use separate ports");
  }
  if (missingSecrets.length) problems.push(`Fill in placeholder values in ${SECRETS_FILE}: ${missingSecrets.join(", ")}`);
  if (!settings.SECURITY_ENCRYPTION_KEY) problems.push("security.encryption_key is required");
  if (!settings.SECURITY_JWT_SECRET) problems.push("security.jwt_secret is required");
  if (settings.ENVIRONMENT !== "development" && settings.APP_PUBLIC_URL.startsWith("http://")) problems.push("app.public_url must use https outside development");
  if (settings.SECURITY_ENCRYPTION_KEY) {
    try {
      keyRing();
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
    }
  }
  return problems;
}

export function isEntryPoint(moduleUrl: string): boolean {
  return Boolean(process.argv[1]) && fileURLToPath(moduleUrl) === path.resolve(process.argv[1]);
}

if (isEntryPoint(import.meta.url)) {
  const app = buildApp();
  let worker: { stop: () => Promise<void> } | null = null;
  let gateway: ReturnType<typeof buildPreviewGateway> | null = null;
  let previewTimer: ReturnType<typeof setInterval> | null = null;
  app.addHook("onClose", async () => {
    if (previewTimer) clearInterval(previewTimer);
    await gateway?.close();
  });
  try {
    if (!secretsFileFound) app.log.warn(`${SECRETS_FILE} not found; using environment variables only`);
    const problems = [...startupProblems(), ...corsProblems(settings.ENVIRONMENT, process.env.CORS_ORIGINS, settings.CORS_ORIGINS)];
    if (problems.length) throw new Error(problems.join("; "));
    await runMigrations({ log: (message) => app.log.info(message) });
    await app.listen({ host: settings.API_HOST, port: settings.API_PORT });
    if (settings.WORKSPACE_PREVIEW_ORIGIN) {
      gateway = buildPreviewGateway();
      await gateway.listen({ host: settings.API_HOST, port: settings.WORKSPACE_PREVIEW_PORT });
      await cleanupPreviews();
      let cleaning = false;
      previewTimer = setInterval(() => {
        if (cleaning) return;
        cleaning = true;
        void cleanupPreviews().catch((error: unknown) => app.log.error({ err: error }, "preview expiry cleanup failed"))
          .finally(() => { cleaning = false; });
      }, 30_000);
      previewTimer.unref();
    }
    if (settings.WORKER_ENABLED) worker = startWorker(app.log);
    app.log.info({ environment: settings.ENVIRONMENT }, "API started");
    if (settings.ENVIRONMENT !== "production") app.log.info(`Swagger UI: http://localhost:${settings.API_PORT}/docs`);
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      process.once(signal, () => {
        void (async () => {
          await worker?.stop();
          await app.close();
        })();
      });
    }
  } catch (error) {
    app.log.error(error);
    const code = (error as { code?: string }).code;
    if (code === "3D000" || code === "28P01" || code === "ECONNREFUSED") {
      app.log.error("Cannot reach the database. Create it (e.g. in pgAdmin) and check the database section of config/config.yaml.");
    }
    await worker?.stop();
    await app.close();
    process.exitCode = 1;
  }
}
