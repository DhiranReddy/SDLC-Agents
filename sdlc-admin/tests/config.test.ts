import assert from "node:assert/strict";
import test from "node:test";
import { loadSettings, secretsToEnv, unfilledSecrets } from "../src/config.js";

test("normalizes log levels and treats an empty GitHub App ID as unconfigured", () => {
  const settings = loadSettings({ LOG_LEVEL: "INFO", GITHUB_APP_ID: "", GITHUB_APP_SLUG: "" });
  assert.equal(settings.LOG_LEVEL, "info");
  assert.equal(settings.GITHUB_APP_ID, undefined);
  assert.equal(settings.GITHUB_APP_SLUG, undefined);
  assert.equal(loadSettings({ GITHUB_APP_ID: "123" }).GITHUB_APP_ID, "123");
});

test("validates GitHub Actions worker configuration and job IDs", () => {
  const settings = loadSettings({
    GITHUB_ACTIONS_WORKER_ENABLED: "true",
    GITHUB_ACTIONS_WORKER_TOKEN: "test-token",
    GITHUB_ACTIONS_WORKER_REPOSITORY: "owner/repository",
    WORKER_JOB_ID: "42",
  });
  assert.equal(settings.GITHUB_ACTIONS_WORKER_ENABLED, true);
  assert.equal(settings.GITHUB_ACTIONS_WORKER_REPOSITORY, "owner/repository");
  assert.equal(settings.GITHUB_ACTIONS_WORKER_WORKFLOW, "sdlc-worker.yml");
  assert.equal(settings.GITHUB_ACTIONS_WORKER_START_TIMEOUT_SECONDS, 900);
  assert.equal(settings.WORKER_JOB_ID, 42);
  assert.throws(() => loadSettings({ GITHUB_ACTIONS_WORKER_REPOSITORY: "not-a-repository" }), /GITHUB_ACTIONS_WORKER_REPOSITORY/);
  assert.throws(() => loadSettings({ WORKER_JOB_ID: "9007199254740992" }), /WORKER_JOB_ID/);
});

test("treats unset optional provider flags as unconfigured", () => {
  const settings = loadSettings({
    OPENAI_COMPATIBLE_ENABLE_THINKING: "",
    OPENAI_COMPATIBLE_FORCE_NONEMPTY_CONTENT: "",
    OPENAI_COMPATIBLE_BASE_URL: "",
    OPENAI_COMPATIBLE_TEMPERATURE: "",
    OPENAI_COMPATIBLE_TOP_P: "",
    AZURE_OPENAI_ENDPOINT: "",
    HUGGINGFACE_BASE_URL: "",
    AGENT_CHAT_MODEL: "",
    AGENT_FIX_MODEL: "",
  });
  assert.equal(settings.OPENAI_COMPATIBLE_ENABLE_THINKING, undefined);
  assert.equal(settings.OPENAI_COMPATIBLE_FORCE_NONEMPTY_CONTENT, undefined);
  assert.equal(settings.OPENAI_COMPATIBLE_BASE_URL, undefined);
  assert.equal(settings.OPENAI_COMPATIBLE_TEMPERATURE, undefined);
  assert.equal(settings.OPENAI_COMPATIBLE_TOP_P, undefined);
  assert.equal(settings.AZURE_OPENAI_ENDPOINT, undefined);
  assert.equal(settings.HUGGINGFACE_BASE_URL, undefined);
  assert.equal(settings.AGENT_CHAT_MODEL, undefined);
  assert.equal(settings.AGENT_FIX_MODEL, undefined);
});

test("loads independent Hugging Face model settings with the Inference Providers default URL", () => {
  const settings = loadSettings({
    HUGGINGFACE_API_KEY: "hf-test",
    HUGGINGFACE_MODELS: "org/model-a, org/model-b",
  });
  assert.equal(settings.HUGGINGFACE_API_KEY, "hf-test");
  assert.equal(settings.HUGGINGFACE_BASE_URL, undefined);
  assert.deepEqual(settings.HUGGINGFACE_MODELS, ["org/model-a", "org/model-b"]);
});

test("database section builds an encoded DATABASE_URL", () => {
  const env = secretsToEnv({
    database: { host: "db.local", port: 6543, name: "sdlc", user: "app user", password: "p@ss:w/rd#1" },
  });
  assert.equal(env.DATABASE_URL, "postgresql://app%20user:p%40ss%3Aw%2Frd%231@db.local:6543/sdlc");
});

test("other sections map to setting names and skip empty and placeholder values", () => {
  assert.deepEqual(
    secretsToEnv({ google: { client_id: "id", client_secret: "<google-client-secret>", hd: null }, anthropic: { api_key: "k", model: "" } }),
    { GOOGLE_CLIENT_ID: "id", ANTHROPIC_API_KEY: "k" },
  );
});

test("only placeholders in required sections block startup", () => {
  assert.deepEqual(
    unfilledSecrets({
      database: { host: "localhost", user: "<db-user>", password: " <db-password> " },
      security: { jwt_secret: "<jwt-secret>" },
      google: { client_id: "<google-client-id>" },
    }),
    ["database.user", "database.password", "security.jwt_secret"],
  );
  assert.deepEqual(unfilledSecrets({ database: { user: "postgres", password: "secret" }, github_oauth: { client_id: "<id>" } }), []);
});

test("LangSmith is opt-in and accepts YAML booleans without enabling placeholder credentials", () => {
  const config = loadSettings(secretsToEnv({
    langsmith: { tracing: false, api_key: "<langsmith-api-key>", agent_id: "sdlc-agent", agent_environment: "local" },
  }));
  assert.equal(config.LANGSMITH_TRACING, false);
  assert.equal(config.LANGSMITH_API_KEY, undefined);
  assert.equal(loadSettings({}).LANGSMITH_TRACING, false);
  assert.equal(loadSettings({}).LANGSMITH_ENDPOINT, "https://apac.api.smith.langchain.com");
  assert.equal(loadSettings({}).LANGSMITH_AGENT_ENVIRONMENT, "local");
  assert.equal(loadSettings({ LANGSMITH_TRACING: "true" }).LANGSMITH_TRACING, true);
  assert.throws(() => loadSettings({ LANGSMITH_TRACING: "yes" }), /LANGSMITH_TRACING/);
  assert.throws(() => loadSettings({ LANGSMITH_AGENT_ID: "Invalid agent!" }), /LANGSMITH_AGENT_ID/);
});

test("Resend SMTP credentials map from YAML and accept resend as the mail provider", () => {
  const env = secretsToEnv({
    mail: { provider: "resend" },
    resend: { api_key: "test-resend-key", from_email: "SDLC Agent <mail@example.test>" },
  });
  const config = loadSettings(env);
  assert.equal(config.MAIL_PROVIDER, "resend");
  assert.equal(config.RESEND_API_KEY, "test-resend-key");
  assert.equal(config.RESEND_FROM_EMAIL, "SDLC Agent <mail@example.test>");
});
