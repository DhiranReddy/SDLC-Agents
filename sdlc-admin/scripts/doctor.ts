import { settings } from "../src/config.js";
import { pool } from "../src/db.js";
import { isRemovedModelId, parseModelId, selectProvider } from "../src/agent/providers/index.js";
import { getDriver } from "../src/sandbox/index.js";

type Diagnostic = { name: string; status: "ok" | "warning" | "failed"; detail: string };

const checks: Diagnostic[] = [];
try {
  try {
    await pool.query("SELECT model_id FROM agent_runs LIMIT 0");
    checks.push({ name: "database", status: "ok", detail: "Connected; run schema is current." });
  } catch (error) {
    const code = error instanceof Error && "code" in error ? String(error.code) : "";
    checks.push({
      name: "database",
      status: "failed",
      detail: code === "3D000"
        ? "The configured database does not exist. Create it, then run npm run migrate --workspace sdlc-admin."
        : code === "42703" || code === "42P01"
          ? "Database schema is missing migrations. Run npm run migrate --workspace sdlc-admin."
          : `Cannot connect to the configured database (${code || "connection error"}). Check the local database service and credentials.`,
    });
  }

  if (settings.SANDBOX_DRIVER === "fly") {
    checks.push({ name: "sandbox", status: "failed", detail: "The Fly driver is not implemented. Configure the Docker driver on a dedicated sandbox host." });
  } else {
    const driver = getDriver(settings.SANDBOX_DRIVER);
    try {
      const problem = await driver.unavailableReason?.();
      checks.push({
        name: "sandbox",
        status: problem ? (settings.ENVIRONMENT === "development" && settings.SANDBOX_FALLBACK === "edit_only" ? "warning" : "failed") : "ok",
        detail: problem
          ? "Docker daemon is unavailable. Start Docker Desktop or configure DOCKER_HOST. Development edit-only output is NOT verified."
          : "Docker daemon is reachable; this check does not pull images or run repository code.",
      });
    } finally {
      await driver.close?.();
    }
  }

  const model = settings.AGENT_FIX_MODEL ?? settings.AGENT_CHAT_MODEL ?? settings.ANTHROPIC_MODEL;
  const removed = isRemovedModelId(model);
  const provider = removed ? null : parseModelId(model).provider;
  const configured = !removed && (provider === "anthropic"
    ? Boolean(settings.ANTHROPIC_API_KEY)
    : provider === "azure_openai"
      ? Boolean(settings.AZURE_OPENAI_ENDPOINT && settings.AZURE_OPENAI_API_KEY)
      : provider === "openai_compatible"
        ? Boolean(settings.OPENAI_COMPATIBLE_BASE_URL && settings.OPENAI_COMPATIBLE_API_KEY)
        : false);
  checks.push({
    name: "fix_model",
    status: configured ? "ok" : "warning",
    detail: configured
      ? `${model}: host credentials configured. Model access and tool-calling quality require a real run.`
      : removed
        ? `${model}: Hugging Face support was removed. Set SDLC_AGENT_FIX_MODEL or SDLC_AGENT_CHAT_MODEL to a supported model.`
        : `${model}: requires a connected user model account or provider credentials before running.`,
  });
  if (process.argv.includes("--probe-model") && configured) {
    try {
      const selected = selectProvider(model);
      const result = await selected.provider.stream({
        model: selected.model,
        system: "Call confirm_readiness with value ready. This is a synthetic connectivity and tool-calling check.",
        messages: [{ role: "user", content: "Confirm readiness using the tool." }],
        tools: [{ name: "confirm_readiness", description: "Confirm model tool calling works.", input_schema: { type: "object", properties: { value: { type: "string", enum: ["ready"] } }, required: ["value"] } }],
        maxTokens: 1024,
        signal: AbortSignal.timeout(60_000),
      });
      const passed = result.content.some((block) => block.type === "tool_use" && block.name === "confirm_readiness"
        && typeof block.input === "object" && block.input !== null && "value" in block.input && block.input.value === "ready");
      checks.push({ name: "model_probe", status: passed ? "ok" : "failed", detail: passed ? "Synthetic tool call received; no repository content was sent." : "The model did not return the requested synthetic tool call. Check model/tool support and output limits." });
    } catch (error) {
      let detail = error instanceof Error ? error.message : "Model probe failed";
      for (const key of [settings.ANTHROPIC_API_KEY, settings.AZURE_OPENAI_API_KEY, settings.OPENAI_COMPATIBLE_API_KEY]) {
        if (key) detail = detail.replaceAll(key, "[REDACTED]");
      }
      checks.push({ name: "model_probe", status: "failed", detail: detail.slice(0, 1000) });
    }
  }
  console.log(JSON.stringify({ status: checks.some((check) => check.status === "failed") ? "failed" : checks.some((check) => check.status === "warning") ? "degraded" : "ok", checks }, null, 2));
  if (checks.some((check) => check.status !== "ok")) process.exitCode = 1;
} finally {
  await pool.end();
}
