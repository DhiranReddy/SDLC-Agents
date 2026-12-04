import type { FastifyInstance } from "fastify";
import Docker from "dockerode";
import { z } from "zod";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { azureOpenAIConfig, isRemovedModelId, openAICompatibleConfig, parseModelId, useFakeProvider } from "../agent/providers/index.js";
import { currentUser, requireRole } from "../auth/middleware.js";
import { settings } from "../config.js";
import { pool } from "../db.js";
import { adminRoles } from "../models.js";
import { operatorRoutes } from "../observability/routes.js";
import { DockerDriver } from "../sandbox/docker-driver.js";
import { bearer } from "./auth.js";

async function sandboxProblem(): Promise<string | null> {
  if (settings.SANDBOX_DRIVER !== "docker") return "The configured sandbox driver is not available.";
  const driver = new DockerDriver(new Docker({ timeout: 3000 }));
  try { return await driver.unavailableReason(); } finally { await driver.close(); }
}

export async function workspaceReadiness(userId: string, checkSandbox = sandboxProblem) {
  const model = settings.AGENT_FIX_MODEL ?? settings.AGENT_CHAT_MODEL ?? settings.ANTHROPIC_MODEL;
  const simulated = useFakeProvider(model);
  const removed = isRemovedModelId(model);
  const parsed = removed ? null : parseModelId(model);
  const [accounts, problem] = await Promise.all([
    pool.query<{ anthropic: boolean; github: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM user_model_connections WHERE user_id = $1 AND provider = 'anthropic' AND $2 = ANY(models)) AS anthropic,
       EXISTS (SELECT 1 FROM oauth_connections WHERE user_id = $1 AND provider = 'github') AS github`,
      [userId, parsed?.model ?? model],
    ),
    checkSandbox(),
  ]);
  const account = accounts.rows[0];
  const configured = !removed && (parsed?.provider === "anthropic" ? Boolean(settings.ANTHROPIC_API_KEY || account.anthropic)
    : parsed?.provider === "azure_openai" ? Boolean(azureOpenAIConfig())
      : parsed?.provider === "openai_compatible" ? Boolean(openAICompatibleConfig())
        : parsed?.provider === "copilot" ? account.github : false);
  return {
    checked_at: new Date().toISOString(),
    sandbox: {
      state: problem ? "unavailable" as const : "reachable" as const,
      detail: problem
        ? "The API host cannot use the configured sandbox. Ask the host administrator to check Docker and the sandbox driver."
        : "Docker responds on the API host. Worker connectivity, images and project commands still need a real run.",
    },
    model: {
      state: configured && !simulated ? "configured" as const : "missing" as const,
      detail: simulated ? "The offline fake provider is selected. Configure a real model provider before a staging dry run."
        : removed ? "Hugging Face support was removed. Set AGENT_FIX_MODEL or AGENT_CHAT_MODEL to a supported provider."
        : configured
        ? "Default fix-model credentials are configured. Live access and tool calling are not verified; chat selections may differ."
        : "The default fix model needs provider credentials or a matching connected model account. Review model selection in chat.",
    },
  };
}

export async function healthRoutes(app: FastifyInstance): Promise<void> {
  app.withTypeProvider<ZodTypeProvider>().get("/workspace/readiness", {
    preHandler: requireRole(adminRoles),
    schema: {
      tags: ["Health"], summary: "Read-only admin setup checks; does not call models or run containers", security: bearer,
      response: { 200: z.object({
        checked_at: z.string(),
        sandbox: z.object({ state: z.enum(["reachable", "unavailable"]), detail: z.string() }),
        model: z.object({ state: z.enum(["configured", "missing"]), detail: z.string() }),
      }) },
    },
  }, async (request) => workspaceReadiness(currentUser(request).id));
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
