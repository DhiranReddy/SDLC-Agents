import { z } from "zod";
import dotenv from "dotenv";
import path from "node:path";
import { existsSync } from "node:fs";

for (const candidate of [
  path.resolve(process.cwd(), ".env"),
  path.resolve(process.cwd(), "../../.env"),
  path.resolve(process.cwd(), "apps/api/.env"),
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

const settingsSchema = z.object({
  ENVIRONMENT: z.enum(["development", "staging", "production"]).default("development"),
  LOG_LEVEL: z.string().default("info"),
  API_HOST: z.string().default("0.0.0.0"),
  API_PORT: z.coerce.number().int().positive().default(8000),
  CORS_ORIGINS: csv(["http://localhost:3000"]),
  DATABASE_URL: z.string().default("postgresql://sdlc:sdlc@localhost:5432/sdlc"),
  REDIS_URL: z.string().default("redis://localhost:6379/0"),
  S3_ENDPOINT_URL: z.string().optional(),
  S3_REGION: z.string().default("us-east-1"),
  S3_BUCKET: z.string().default("sdlc-artifacts"),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  DEV_USER_EMAIL: z.string().email().default("dev@example.com"),
  SANDBOX_DRIVER: z.enum(["docker", "fly"]).default("docker"),
  SANDBOX_IMAGE: z.string().default("node:22-bookworm"),
  SANDBOX_CPU_LIMIT: z.coerce.number().positive().default(2),
  SANDBOX_MEMORY_MB: z.coerce.number().int().positive().default(4096),
  SANDBOX_TIMEOUT_SECONDS: z.coerce.number().int().positive().default(1800),
  SANDBOX_EGRESS_ALLOWLIST: csv([
    "github.com",
    "api.github.com",
    "codeload.github.com",
    "api.anthropic.com",
  ]),
  FLY_API_TOKEN: z.string().optional(),
  FLY_APP_NAME: z.string().optional(),
  FLY_REGION: z.string().default("iad"),
  RUN_MAX_TOKENS: z.coerce.number().int().positive().default(2_000_000),
  RUN_MAX_WALL_SECONDS: z.coerce.number().int().positive().default(3600),
  RUN_MAX_REPO_MB: z.coerce.number().positive().default(512),
  GITHUB_APP_ID: z.string().optional(),
  GITHUB_APP_SLUG: z.string().optional(),
  GITHUB_APP_PRIVATE_KEY: z.string().optional(),
  GITHUB_APP_WEBHOOK_SECRET: z.string().optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
  ANALYSIS_MODEL: z.string().default("claude-opus-5"),
  ANALYSIS_EFFORT: z.enum(["low", "medium", "high", "xhigh", "max"]).default("xhigh"),
});

export type Settings = z.infer<typeof settingsSchema>;

export function loadSettings(env: NodeJS.ProcessEnv = process.env): Settings {
  const normalized = {
    ...env,
    DATABASE_URL: env.DATABASE_URL?.replace("postgresql+asyncpg://", "postgresql://"),
  };
  const parsed = settingsSchema.safeParse(normalized);
  if (!parsed.success) {
    throw new Error(`Invalid configuration: ${parsed.error.issues.map((i) => i.path.join(".") + " " + i.message).join("; ")}`);
  }
  return parsed.data;
}

export const settings = loadSettings();
