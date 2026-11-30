import assert from "node:assert/strict";
import test from "node:test";
import { secretsToEnv, unfilledSecrets } from "../src/config.js";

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
