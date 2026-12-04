import { z } from "zod";
import dotenv from "dotenv";
import path from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";

// Local credentials normally live in config/config.yaml (git-ignored); SECRETS_FILE overrides the location.
// Precedence: existing environment variables, then config.yaml, then .env.
export const SECRETS_FILE = process.env.SECRETS_FILE
  ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../config/config.yaml");

type Section = Record<string, unknown>;
const placeholder = /^<.*>$/;

function isSection(value: unknown): value is Section {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function databaseUrl(db: Section): string {
  const text = (key: string) => (db[key] === undefined || db[key] === null ? "" : String(db[key]));
  const user = encodeURIComponent(text("user").trim());
  const password = text("password") ? `:${encodeURIComponent(text("password"))}` : "";
  const host = text("host").trim() || "localhost";
  const port = text("port").trim() || "5432";
  const name = encodeURIComponent(text("name").trim());
  return `postgresql://${user ? `${user}${password}@` : ""}${host}:${port}/${name}`;
}

// Maps config.yaml to setting names: `database` builds DATABASE_URL; `google.client_id` becomes GOOGLE_CLIENT_ID.
// Empty and `<placeholder>` values are skipped, so that feature stays "not configured".
export function secretsToEnv(doc: unknown): Record<string, string> {
  const env: Record<string, string> = {};
  if (!isSection(doc)) return env;
  for (const [section, values] of Object.entries(doc)) {
    if (!isSection(values)) continue;
    if (section === "database") {
      env.DATABASE_URL = databaseUrl(values);
      continue;
    }
    for (const [key, rawValue] of Object.entries(values)) {
      // Lists of plain values (e.g. azure_openai.deployments) become comma-separated settings.
      const value = Array.isArray(rawValue) && rawValue.every((item) => typeof item !== "object") ? rawValue.join(",") : rawValue;
      if (value === null || value === undefined || value === "" || typeof value === "object") continue;
      if (typeof value === "string" && placeholder.test(value.trim())) continue;
      env[`${section}_${key}`.toUpperCase()] = String(value);
    }
  }
  return env;
}

/** Sections the API cannot start without; placeholders elsewhere only disable that integration. */
export const REQUIRED_SECTIONS = ["database", "security"] as const;

// Required entries still holding a `<placeholder>` value.
export function unfilledSecrets(doc: unknown): string[] {
  if (!isSection(doc)) return [];
  return Object.entries(doc).flatMap(([section, values]) =>
    isSection(values) && (REQUIRED_SECTIONS as readonly string[]).includes(section)
      ? Object.entries(values)
        .filter(([, value]) => typeof value === "string" && placeholder.test(value.trim()))
        .map(([key]) => `${section}.${key}`)
      : [],
  );
}

function readSecretsFile(file: string): unknown {
  if (!existsSync(file)) return undefined;
  try {
    return parseYaml(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`Cannot parse ${file}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

const secrets = readSecretsFile(SECRETS_FILE);
export const secretsFileFound = existsSync(SECRETS_FILE);
export const missingSecrets = unfilledSecrets(secrets);
for (const [name, value] of Object.entries(secretsToEnv(secrets))) {
  if (process.env[name] === undefined) process.env[name] = value;
}

for (const candidate of [
  path.resolve(process.cwd(), ".env"),
  path.resolve(process.cwd(), "../.env"),
  path.resolve(process.cwd(), "sdlc-admin/.env"),
]) {
  if (existsSync(candidate)) {
    dotenv.config({ path: candidate });
    break;
  }
}

const csv = (fallback: string[]) =>
  z.preprocess(
    (value) => {
      if (typeof value !== "string") return value ?? fallback;
      const trimmed = value.trim();
      if (trimmed.startsWith("[")) {
        try {
          return JSON.parse(trimmed) as unknown;
        } catch {
          return value;
        }
      }
      return trimmed.split(",").map((item) => item.trim()).filter(Boolean);
    },
    z.array(z.string()),
  );

const optionalBoolean = z.preprocess(
  (value) => value === "" ? undefined : value,
  z.enum(["true", "false"]).transform((value) => value === "true").optional(),
);

// Each setting maps to config/config.yaml as <section>.<key>, e.g. GOOGLE_CLIENT_ID -> google.client_id.
const settingsSchema = z.object({
  ENVIRONMENT: z.enum(["development", "staging", "production"]).default("development"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  APP_RELEASE: z.string().min(1).max(120).optional(),
  GIT_SHA: z.string().min(1).max(120).optional(),
  OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: z.string().url().optional(),
  OTEL_EXPORTER_OTLP_HEADERS: z.string().optional(),
  OTEL_TRACE_SAMPLE_RATE: z.coerce.number().min(0).max(1).default(1),
  LANGSMITH_TRACING: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
  LANGSMITH_API_KEY: z.string().optional(),
  LANGSMITH_ENDPOINT: z.string().url().default("https://apac.api.smith.langchain.com"),
  LANGSMITH_AGENT_ID: z.string().regex(/^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/).optional(),
  LANGSMITH_AGENT_ENVIRONMENT: z.enum(["local", "development", "staging", "production"]).default("local"),
  LANGSMITH_WORKSPACE_ID: z.string().uuid().optional(),
  API_HOST: z.string().default("0.0.0.0"),
  API_PORT: z.coerce.number().int().positive().default(8000),
  WORKSPACE_PREVIEW_ORIGIN: z.string().optional(),
  WORKSPACE_PREVIEW_PORT: z.coerce.number().int().min(1024).max(65535).default(8101),
  // Largest request body accepted by most routes; attachment uploads and webhooks have their own larger limits.
  API_BODY_LIMIT_KB: z.coerce.number().int().positive().default(1024),
  CORS_ORIGINS: csv(["http://localhost:3000"]),
  DATABASE_URL: z.string().default("postgresql://sdlc:sdlc@localhost:5432/sdlc"),

  // Public URLs: OAuth callbacks are built from APP_PUBLIC_URL; browsers are sent back to APP_FRONTEND_URL.
  APP_PUBLIC_URL: z.string().url().default("http://localhost:8000"),
  APP_FRONTEND_URL: z.string().url().default("http://localhost:3000"),

  // 32 random bytes, base64. ENCRYPTION_KEY encrypts stored OAuth tokens; JWT_SECRET signs access tokens.
  SECURITY_ENCRYPTION_KEY: z.string().optional(),
  SECURITY_JWT_SECRET: z.string().optional(),
  // Key ring: older encryption keys that can still decrypt (comma-separated / yaml list); `npm run rotate-keys` re-encrypts with the current key.
  SECURITY_PREVIOUS_ENCRYPTION_KEYS: csv([]),
  // Optional Azure Key Vault secret holding the encryption key (read with the host's managed identity); replaces encryption_key.
  SECURITY_ENCRYPTION_KEY_VAULT_SECRET_URI: z.string().url().optional(),

  // Sessions: short-lived access token, rotating refresh token with idle and absolute lifetimes.
  SESSION_ACCESS_TTL_MINUTES: z.coerce.number().int().positive().default(15),
  SESSION_REFRESH_IDLE_DAYS: z.coerce.number().int().positive().default(7),
  SESSION_REFRESH_MAX_DAYS: z.coerce.number().int().positive().default(30),
  // Refresh-token cookie. Use "none" (requires https) when the frontend and API are on different sites.
  SESSION_COOKIE_SAMESITE: z.enum(["lax", "strict", "none"]).default("lax"),
  SESSION_COOKIE_DOMAIN: z.string().optional(),

  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  GITHUB_OAUTH_CLIENT_ID: z.string().optional(),
  GITHUB_OAUTH_CLIENT_SECRET: z.string().optional(),
  GITHUB_APP_ID: z.string().regex(/^[1-9]\d*$/).optional(),
  GITHUB_APP_SLUG: z.string().regex(/^[a-zA-Z0-9-]+$/).optional(),
  GITHUB_APP_PRIVATE_KEY: z.string().optional(),
  GITHUB_ACTIONS_WORKER_ENABLED: z.preprocess((value) => value === undefined ? undefined : String(value) === "true", z.boolean()).default(false),
  GITHUB_ACTIONS_WORKER_TOKEN: z.string().optional(),
  GITHUB_ACTIONS_WORKER_REPOSITORY: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/).optional(),
  GITHUB_ACTIONS_WORKER_WORKFLOW: z.string().min(1).max(128).default("sdlc-worker.yml"),
  GITHUB_ACTIONS_WORKER_REF: z.string().min(1).max(255).default("main"),
  GITHUB_ACTIONS_WORKER_START_TIMEOUT_SECONDS: z.coerce.number().int().positive().default(900),
  // Microsoft Entra ID app with the Azure DevOps delegated permission (covers Repos and Boards).
  AZURE_DEVOPS_OAUTH_TENANT_ID: z.string().default("organizations"),
  AZURE_DEVOPS_OAUTH_CLIENT_ID: z.string().optional(),
  AZURE_DEVOPS_OAUTH_CLIENT_SECRET: z.string().optional(),
  // Atlassian OAuth 2.0 (3LO) app for Jira Cloud.
  ATLASSIAN_OAUTH_CLIENT_ID: z.string().optional(),
  ATLASSIAN_OAUTH_CLIENT_SECRET: z.string().optional(),

  ANTHROPIC_API_KEY: z.string().optional(),
  ANTHROPIC_MODEL: z.string().default("claude-opus-5"),
  // Extra models users may pick in chat (comma-separated ids); ANTHROPIC_MODEL is always offered and is the default.
  ANTHROPIC_CHAT_MODELS: csv([]),
  ANTHROPIC_MAX_OUTPUT_TOKENS: z.coerce.number().int().positive().default(16_000),

  // Azure OpenAI chat models; each deployment is offered in chat as `azure:<deployment>` once endpoint, key and deployments are set.
  AZURE_OPENAI_ENDPOINT: z.string().url().optional(),
  AZURE_OPENAI_API_KEY: z.string().optional(),
  AZURE_OPENAI_API_VERSION: z.string().default("2024-10-21"),
  AZURE_OPENAI_DEPLOYMENTS: csv([]),
  AZURE_OPENAI_MAX_OUTPUT_TOKENS: z.coerce.number().int().positive().default(16_000),

  // NVIDIA's OpenAI-compatible Chat Completions API; models appear in chat as `oc:<model>`.
  OPENAI_COMPATIBLE_NAME: z.string().default("NVIDIA"),
  OPENAI_COMPATIBLE_BASE_URL: z.string().url().optional(),
  OPENAI_COMPATIBLE_API_KEY: z.string().optional(),
  OPENAI_COMPATIBLE_MODELS: csv([]),
  OPENAI_COMPATIBLE_TEMPERATURE: z.coerce.number().min(0).max(2).optional(),
  OPENAI_COMPATIBLE_TOP_P: z.coerce.number().gt(0).max(1).optional(),
  // NVIDIA Nemotron's chat-template flags are needed to preserve tool-call output.
  OPENAI_COMPATIBLE_ENABLE_THINKING: optionalBoolean,
  OPENAI_COMPATIBLE_FORCE_NONEMPTY_CONTENT: optionalBoolean,
  OPENAI_COMPATIBLE_MAX_OUTPUT_TOKENS: z.coerce.number().int().positive().default(16_384),

  // Hugging Face Inference Providers; models appear in chat as `hf:<model>`.
  HUGGINGFACE_BASE_URL: z.string().url().optional(),
  HUGGINGFACE_API_KEY: z.string().optional(),
  HUGGINGFACE_MODELS: csv([]),
  HUGGINGFACE_MAX_OUTPUT_TOKENS: z.coerce.number().int().positive().default(16_384),

  // Default model in the chat picker (e.g. `oc:nvidia/...` or `hf:org/model`); defaults to ANTHROPIC_MODEL.
  AGENT_CHAT_MODEL: z.string().optional(),
  // Model for fix runs (any chat model id, e.g. `azure:gpt-4o`, `oc:nvidia/...` or `hf:org/model`); defaults to ANTHROPIC_MODEL.
  AGENT_FIX_MODEL: z.string().optional(),

  // Outlook mail through Microsoft Graph (app-only Mail.Send) and Gmail through the Gmail API.
  OUTLOOK_TENANT_ID: z.string().optional(),
  OUTLOOK_CLIENT_ID: z.string().optional(),
  OUTLOOK_CLIENT_SECRET: z.string().optional(),
  OUTLOOK_SENDER: z.string().optional(),
  GMAIL_CLIENT_ID: z.string().optional(),
  GMAIL_CLIENT_SECRET: z.string().optional(),
  GMAIL_REFRESH_TOKEN: z.string().optional(),
  GMAIL_SENDER: z.string().optional(),
  RESEND_API_KEY: z.string().optional(),
  RESEND_FROM_EMAIL: z.string().optional(),
  // Transactional email (verification, password reset): "outlook" | "gmail" | "resend" | "log" (written to the API log).
  // Unset: the first fully configured sender, else "log".
  MAIL_PROVIDER: z.enum(["outlook", "gmail", "resend", "log"]).optional(),
  // Email the user who started a fix run about every stage of it (started, needs input, pushed, failed, PR raised,
  // merged, closed), from the app's mailbox, in addition to the configured channels.
  NOTIFICATIONS_EMAIL_REQUESTER: z.preprocess((value) => value === undefined ? undefined : String(value) === "true", z.boolean()).default(true),
  SLACK_CLIENT_ID: z.string().optional(),
  SLACK_CLIENT_SECRET: z.string().optional(),
  TELEGRAM_BOT_TOKEN: z.string().regex(/^\d+:[A-Za-z0-9_-]+$/).optional(),
  TELEGRAM_WEBHOOK_SECRET: z.string().regex(/^[A-Za-z0-9_-]{16,256}$/).optional(),

  // Shared secrets configured on repository webhooks (GitHub) and service hooks (Azure DevOps).
  WEBHOOKS_GITHUB_SECRET: z.string().optional(),
  WEBHOOKS_AZURE_DEVOPS_SECRET: z.string().optional(),
  // Jira Cloud webhooks send this value in X-SDLC-Webhook-Secret.
  WEBHOOKS_JIRA_SECRET: z.string().optional(),

  SANDBOX_DRIVER: z.enum(["docker", "fly"]).default("docker"),
  // When the sandbox (Docker) is unreachable: "edit_only" still fixes and pushes the branch, marked as not verified
  // (no install/build/test runs); "fail" stops the run instead.
  SANDBOX_FALLBACK: z.enum(["edit_only", "fail"]).default("edit_only"),
  SANDBOX_CPU_LIMIT: z.coerce.number().positive().default(2),
  SANDBOX_MEMORY_MB: z.coerce.number().int().positive().default(4096),
  SANDBOX_DISK_MB: z.coerce.number().int().positive().default(8192),
  // "none" blocks all network access; "open" allows it so dependencies can be installed.
  // Production should use "open" only behind an egress allowlist proxy.
  SANDBOX_NETWORK: z.enum(["none", "open"]).default("open"),
  SANDBOX_COMMAND_TIMEOUT_SECONDS: z.coerce.number().int().positive().default(900),
  FLY_API_TOKEN: z.string().optional(),
  FLY_APP_NAME: z.string().optional(),
  FLY_REGION: z.string().default("iad"),

  RUN_MAX_TOKENS: z.coerce.number().int().positive().default(2_000_000),
  RUN_MAX_WALL_SECONDS: z.coerce.number().int().positive().default(3600),
  RUN_MAX_AGENT_STEPS: z.coerce.number().int().positive().default(80),
  // Fix branches are <prefix>/<ticket>: the bug prefix for Bug/Defect/Incident tickets, the feature prefix for the rest.
  RUN_BRANCH_PREFIX_BUG: z.string().regex(/^[A-Za-z0-9._-]+$/).default("bugfix"),
  RUN_BRANCH_PREFIX_FEATURE: z.string().regex(/^[A-Za-z0-9._-]+$/).default("feature"),
  // Tool calls allowed across all attempts of one fix run.
  RUN_MAX_TOOL_CALLS: z.coerce.number().int().positive().default(300),
  RUN_MAX_ATTEMPTS: z.coerce.number().int().positive().default(3),
  RUN_MAX_PER_USER_PER_DAY: z.coerce.number().int().positive().default(25),
  WORKER_CONCURRENCY: z.coerce.number().int().positive().default(2),
  // Run the job worker inside the API process (simple setups); set false and run `npm run worker` separately in production.
  WORKER_ENABLED: z.preprocess((value) => value === undefined ? undefined : String(value) === "true", z.boolean()).default(true),
  // Set by the GitHub Actions worker workflow to claim exactly one queued fix job.
  WORKER_JOB_ID: z.coerce.number().int().positive().safe().optional(),
  // Where repositories are cloned during a run; defaults to <OS temp>/sdlc-agent.
  WORKSPACE_DIR: z.string().optional(),
  // Background jobs: default attempts per job, exponential backoff between attempts (base * 2^(attempt-1), capped).
  JOB_MAX_ATTEMPTS: z.coerce.number().int().positive().default(3),
  JOB_BACKOFF_BASE_SECONDS: z.coerce.number().positive().default(30),
  JOB_BACKOFF_MAX_SECONDS: z.coerce.number().positive().default(3600),
  // A job or run whose worker heartbeat is older than this is treated as abandoned and recovered.
  WORKER_LEASE_SECONDS: z.coerce.number().int().positive().default(180),

  // Observability: bearer token for GET /metrics and /ops/*; when unset they are only served outside production.
  METRICS_TOKEN: z.string().optional(),
  // When set, a standalone worker (`npm run worker`) serves its own /metrics on this port.
  METRICS_WORKER_PORT: z.coerce.number().int().positive().optional(),

  // Data retention, applied by the hourly maintenance job in the worker.
  MAINTENANCE_INTERVAL_MINUTES: z.coerce.number().positive().default(60),
  RETENTION_RUN_EVENTS_DAYS: z.coerce.number().int().positive().default(90),
  RETENTION_UNSENT_ATTACHMENT_HOURS: z.coerce.number().positive().default(24),
  RETENTION_DONE_JOBS_DAYS: z.coerce.number().int().positive().default(7),

  // Chat attachment storage: "local" (STORAGE_LOCAL_DIR) or "azure" (a container SAS URL with read/write/delete rights).
  STORAGE_DRIVER: z.enum(["local", "azure"]).default("local"),
  STORAGE_LOCAL_DIR: z.string().default("./data/attachments"),
  STORAGE_AZURE_CONTAINER_SAS_URL: z.string().url().optional(),

  // Development only: enables POST /auth/dev-login so the API can be used without Google.
  DEV_LOGIN_ENABLED: z.preprocess((value) => value === undefined ? undefined : String(value) === "true", z.boolean()).default(true),
});

export type Settings = z.infer<typeof settingsSchema>;

export function loadSettings(env: NodeJS.ProcessEnv = process.env): Settings {
  const optional = (value: string | undefined) => value?.trim() || undefined;
  const normalized = {
    ...env,
    LOG_LEVEL: env.LOG_LEVEL?.trim().toLowerCase(),
    GITHUB_APP_ID: env.GITHUB_APP_ID?.trim() || undefined,
    GITHUB_APP_SLUG: env.GITHUB_APP_SLUG?.trim() || undefined,
    AZURE_OPENAI_ENDPOINT: optional(env.AZURE_OPENAI_ENDPOINT),
    OPENAI_COMPATIBLE_BASE_URL: optional(env.OPENAI_COMPATIBLE_BASE_URL),
    OPENAI_COMPATIBLE_TEMPERATURE: optional(env.OPENAI_COMPATIBLE_TEMPERATURE),
    OPENAI_COMPATIBLE_TOP_P: optional(env.OPENAI_COMPATIBLE_TOP_P),
    HUGGINGFACE_BASE_URL: optional(env.HUGGINGFACE_BASE_URL),
    AGENT_CHAT_MODEL: optional(env.AGENT_CHAT_MODEL),
    AGENT_FIX_MODEL: optional(env.AGENT_FIX_MODEL),
    DATABASE_URL: env.DATABASE_URL?.replace("postgresql+asyncpg://", "postgresql://"),
  };
  const parsed = settingsSchema.safeParse(normalized);
  if (!parsed.success) {
    throw new Error(`Invalid configuration: ${parsed.error.issues.map((i) => i.path.join(".") + " " + i.message).join("; ")}`);
  }
  return parsed.data;
}

export const settings = loadSettings();
