// Seeds the account, project and fake integrations the Playwright end-to-end suite (sdlc-ui/e2e) signs in with.
// Idempotent: re-running resets the e2e user's chats and the e2e project's runs. Refuses to run in production.
//
//   npm run e2e:seed --workspace sdlc-admin
//
// Environment: E2E_EMAIL, E2E_PASSWORD, E2E_PROJECT, E2E_BOARDS_URL (the fake Azure Boards server, sdlc-ui/e2e/fake-boards.mjs),
// plus an explicit test DATABASE_URL set before imports; never defaults to the application's configured database.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { settings } from "../src/config.js";
import { pool } from "../src/db.js";
import { createPasswordUser } from "../src/auth/identities.js";
import { hashPassword } from "../src/auth/passwords.js";
import { runMigrations } from "../src/migrate.js";
import { encryptSecret } from "../src/secrets.js";

export const E2E_DEFAULTS = {
  email: "e2e@example.com",
  password: "E2e#Pass2026!",
  name: "E2E Tester",
  project: "E2E Project",
  boardsUrl: "http://127.0.0.1:4010",
  boardsOrganization: "e2e-org",
  boardsProject: "E2E",
} as const;

export interface SeedResult {
  user_id: string;
  org_id: string;
  project_id: string;
  email: string;
  project: string;
}

export async function seedE2E(env: NodeJS.ProcessEnv = process.env): Promise<SeedResult> {
  if (settings.ENVIRONMENT === "production" || env.NODE_ENV === "production") throw new Error("Refusing to seed end-to-end test data in production");
  if (!process.env.DATABASE_URL || new URL(process.env.DATABASE_URL).toString() !== new URL(settings.DATABASE_URL).toString()) {
    throw new Error("Seeding requires an explicit test DATABASE_URL set before importing the application. The configured application database is never an implicit test target.");
  }
  const email = (env.E2E_EMAIL ?? E2E_DEFAULTS.email).trim().toLowerCase();
  const password = env.E2E_PASSWORD ?? E2E_DEFAULTS.password;
  const projectName = env.E2E_PROJECT ?? E2E_DEFAULTS.project;
  const boardsUrl = (env.E2E_BOARDS_URL ?? E2E_DEFAULTS.boardsUrl).replace(/\/+$/, "");

  await runMigrations({ log: () => undefined });

  let user = (await pool.query<{ id: string; org_id: string }>("SELECT id, org_id FROM users WHERE lower(email) = $1", [email])).rows[0];
  if (!user) {
    const created = await createPasswordUser({ email, password, name: E2E_DEFAULTS.name });
    user = (await pool.query<{ id: string; org_id: string }>("SELECT id, org_id FROM users WHERE id = $1", [created.id])).rows[0];
  }
  // A known password, a verified address and admin rights, whatever earlier runs left behind.
  await pool.query("UPDATE users SET password_hash = $2, email_verified = true, is_active = true, role = 'super_admin' WHERE id = $1", [
    user.id,
    await hashPassword(password),
  ]);
  await pool.query("DELETE FROM rate_limits WHERE key = $1", [`login:email:${email}`]);

  const connection = async (provider: "github" | "azure_devops") => {
    const saved = await pool.query<{ id: string }>(
      `INSERT INTO oauth_connections (org_id, user_id, provider, account_id, account_name, access_token_ciphertext, scopes, metadata)
       VALUES ($1, $2, $3, 'e2e-bot', 'e2e-bot', $4, 'e2e', '{"e2e": true}')
       ON CONFLICT (user_id, provider) DO UPDATE SET access_token_ciphertext = EXCLUDED.access_token_ciphertext,
         refresh_token_ciphertext = NULL, token_expires_at = NULL, updated_at = now()
       RETURNING id`,
      [user.org_id, user.id, provider, encryptSecret(`e2e-${provider}-token`)],
    );
    return saved.rows[0].id;
  };
  const githubConnection = await connection("github");
  const boardsConnection = await connection("azure_devops");

  let project = (await pool.query<{ id: string }>("SELECT id FROM projects WHERE org_id = $1 AND lower(name) = lower($2)", [user.org_id, projectName])).rows[0];
  if (!project) {
    project = (
      await pool.query<{ id: string }>(
        `INSERT INTO projects (org_id, name, description, default_branch, run_config, policy, created_by_id)
         VALUES ($1, $2, 'Seeded for end-to-end tests', 'main', $3, '{}', $4) RETURNING id`,
        [
          user.org_id,
          projectName,
          JSON.stringify({ stack: "node", languages: ["typescript"], image: "node:22-bookworm", install: "npm ci", build: null, lint: null, test: "npm test" }),
          user.id,
        ],
      )
    ).rows[0];
  }
  await pool.query(
    `INSERT INTO repositories (org_id, project_id, provider, url, owner, name, branches, connection_id)
     VALUES ($1, $2, 'github', $3, 'e2e-org', 'e2e-repo', ARRAY['main'], $4)
     ON CONFLICT (project_id) DO UPDATE SET connection_id = EXCLUDED.connection_id`,
    [user.org_id, project.id, "https://github.com/e2e-org/e2e-repo", githubConnection],
  );
  await pool.query(
    `INSERT INTO ticket_integrations (org_id, project_id, provider, connection_id, site_url, project_key)
     VALUES ($1, $2, 'azure_boards', $3, $4, $5)
     ON CONFLICT (project_id) DO UPDATE SET provider = 'azure_boards', connection_id = EXCLUDED.connection_id,
       site_url = EXCLUDED.site_url, cloud_id = NULL, project_key = EXCLUDED.project_key`,
    [user.org_id, project.id, boardsConnection, `${boardsUrl}/${E2E_DEFAULTS.boardsOrganization}`, E2E_DEFAULTS.boardsProject],
  );

  // Fresh state for every suite run: no conversations and no runs, so the daily run limit and "already running" checks pass.
  await pool.query("DELETE FROM chat_sessions WHERE user_id = $1", [user.id]);
  await pool.query(
    `UPDATE jobs SET status = 'done' WHERE status IN ('queued', 'running')
       AND payload->>'run_id' IN (SELECT id::text FROM agent_runs WHERE project_id = $1)`,
    [project.id],
  );
  await pool.query("DELETE FROM agent_runs WHERE project_id = $1", [project.id]);

  return { user_id: user.id, org_id: user.org_id, project_id: project.id, email, project: projectName };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  try {
    const result = await seedE2E();
    console.info(`Seeded e2e user ${result.email} with project "${result.project}" (${result.project_id})`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
