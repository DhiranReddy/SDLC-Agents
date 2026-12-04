import assert from "node:assert/strict";
import test from "node:test";
import { loadSettings, secretsToEnv, unfilledSecrets } from "../src/config.js";

test("normalizes log levels and treats an empty GitHub App ID as unconfigured", () => {
  const settings = loadSettings({ LOG_LEVEL: "INFO", GITHUB_APP_ID: "" });
  assert.equal(settings.LOG_LEVEL, "info");
  assert.equal(settings.GITHUB_APP_ID, undefined);
  assert.equal(loadSettings({ GITHUB_APP_ID: "123" }).GITHUB_APP_ID, "123");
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
