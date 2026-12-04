import Fastify, { type FastifyRequest, type FastifyBaseLogger } from "fastify";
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
import { inTransaction, pool } from "./db.js";
import { jobHandler, registerJobHandler, startWorker } from "./jobs/queue.js";
import { runMigrations } from "./migrate.js";
import { observability, requestIdOptions } from "./observability/http.js";
import { createLogger } from "./observability/logger.js";
import { failureDetails } from "./observability/failures.js";
import { AppError } from "./errors.js";
import { safeLogText } from "./observability/redact.js";
import { clientErrorRoutes } from "./routes/client-errors.js";
import { startTracing } from "./observability/tracing.js";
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
import { notificationConnectionRoutes } from "./routes/notification-connections.js";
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
import { dispatchGitHubActionsWorker } from "./lifecycle/github-actions-worker.js";
// Registers the fix_run and notify job handlers.
import "./runs/pipeline.js";
import "./notifications/service.js";

registerJobHandler("github_actions_dispatch", {
  run: async (payload) => {
    const jobId = payload.job_id;
    if (typeof jobId !== "number" || !Number.isSafeInteger(jobId) || jobId < 1) {
      throw new Error("GitHub Actions dispatch job is missing a valid fix job ID");
    }
    await dispatchGitHubActionsWorker(jobId, {
      token: settings.GITHUB_ACTIONS_WORKER_TOKEN ?? "",
      repository: settings.GITHUB_ACTIONS_WORKER_REPOSITORY ?? "",
      workflow: settings.GITHUB_ACTIONS_WORKER_WORKFLOW,
      ref: settings.GITHUB_ACTIONS_WORKER_REF,
    });
  },
  onAbandoned: async (payload, error) => {
    const jobId = payload.job_id;
    if (typeof jobId !== "number" || !Number.isSafeInteger(jobId) || jobId < 1) {
      throw new Error("GitHub Actions dispatch job is missing a valid fix job ID");
    }
    const fixPayload = await inTransaction(async (client) => {
      const failed = await client.query<{ payload: Record<string, unknown> }>(
        `UPDATE jobs SET status = 'dead', finished_at = now(), last_error = $2
         WHERE id = $1 AND kind = 'fix_run' AND status = 'queued' RETURNING payload`,
        [jobId, safeLogText(`GitHub Actions dispatch failed after retries: ${error}`, 4000)],
      );
      if (!failed.rows[0]) return null;
      await client.query(
        "INSERT INTO job_events (job_id, event, message) VALUES ($1, 'dead', $2)",
        [jobId, safeLogText(`GitHub Actions dispatch failed after retries: ${error}`, 4000)],
      );
      return failed.rows[0].payload;
    });
    if (fixPayload?.run_id && typeof fixPayload.run_id === "string") {
      await jobHandler("fix_run")?.onAbandoned?.(fixPayload, `GitHub Actions dispatch failed after retries: ${error}`);
    }
  },
});

declare module "fastify" {
  interface FastifyRequest {
    rawBody?: Buffer;
  }
}

export function buildApp(options: { logger?: FastifyBaseLogger } = {}) {
  const logger: FastifyBaseLogger = options.logger ?? createLogger("api");
  const app = Fastify({
    loggerInstance: logger,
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
    } catch {
      done(new AppError(400, "Request body must be valid JSON.", { code: "INVALID_JSON" }));
    }
  });
  app.register(cookie);
  app.register(cors, {
    origin: allowedOrigins(settings.ENVIRONMENT, settings.CORS_ORIGINS),
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "Last-Event-ID", "Mcp-Protocol-Version", "Mcp-Session-Id", "X-Request-Id"],
    exposedHeaders: ["X-Request-Id"],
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
        code: "VALIDATION_FAILED", request_id: request.id,
      });
    }
    if (error instanceof z.ZodError) return reply.code(422).send({ detail: error.issues, code: "VALIDATION_FAILED", request_id: request.id });
    const statusCode = error instanceof Error && "statusCode" in error && typeof error.statusCode === "number" &&
      error.statusCode >= 400 && error.statusCode < 600 ? error.statusCode : 500;
    const details = failureDetails(error);
    if (statusCode >= 500) request.log.error({ event: "http.failed", err: error, ...details }, "Request failed; use the reference to investigate");
    else request.log.info({ event: "http.rejected", ...details, statusCode, reason: safeLogText(error instanceof Error ? error.message : String(error), 400) }, "Request rejected");
    return reply.code(statusCode).send({
      detail: statusCode === 500 ? "Internal server error" : safeLogText(error instanceof Error ? error.message : String(error), 2000),
      code: details.error_code, request_id: request.id,
    });
  });
  app.setNotFoundHandler((request, reply) => reply.code(404).send({ detail: "Not found", code: "NOT_FOUND", request_id: request.id }));

  app.register(healthRoutes);
  app.register(clientErrorRoutes);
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
  app.register(notificationConnectionRoutes);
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
  if (settings.GITHUB_ACTIONS_WORKER_ENABLED) {
    if (!settings.GITHUB_ACTIONS_WORKER_TOKEN) problems.push("github_actions_worker.token is required when the GitHub Actions worker is enabled");
    if (!settings.GITHUB_ACTIONS_WORKER_REPOSITORY) problems.push("github_actions_worker.repository must be owner/repository when the GitHub Actions worker is enabled");
  }
  return problems;
}

export function isEntryPoint(moduleUrl: string): boolean {
  return Boolean(process.argv[1]) && fileURLToPath(moduleUrl) === path.resolve(process.argv[1]);
}

if (isEntryPoint(import.meta.url)) {
  const app = buildApp();
  let stopTracing = async () => {};
  const fatalMonitor = (error: Error) => app.log.fatal({ event: "process.crashed", err: error, ...failureDetails(error) }, "API process cannot continue");
  process.on("uncaughtExceptionMonitor", fatalMonitor);
  let worker: { stop: () => Promise<void> } | null = null;
  let gateway: ReturnType<typeof buildPreviewGateway> | null = null;
  let previewTimer: ReturnType<typeof setInterval> | null = null;
  app.addHook("onClose", async () => {
    if (previewTimer) clearInterval(previewTimer);
    await gateway?.close();
    await stopTracing();
    process.off("uncaughtExceptionMonitor", fatalMonitor);
  });
  try {
    if (!secretsFileFound) app.log.warn(`${SECRETS_FILE} not found; using environment variables only`);
    const problems = [...startupProblems(), ...corsProblems(settings.ENVIRONMENT, process.env.CORS_ORIGINS, settings.CORS_ORIGINS)];
    if (problems.length) throw new Error(problems.join("; "));
    stopTracing = await startTracing("api", app.log);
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
    if (settings.WORKER_ENABLED) worker = startWorker(app.log.child({ component: "worker" }));
    app.log.info({ event: "api.started", port: settings.API_PORT }, "API started");
    if (settings.ENVIRONMENT !== "production") app.log.info({ event: "api.docs_ready" }, `Swagger UI: http://localhost:${settings.API_PORT}/docs`);
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      process.once(signal, () => {
        void (async () => {
          await worker?.stop();
          app.log.info({ event: "api.stopping", signal }, "API shutting down");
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
