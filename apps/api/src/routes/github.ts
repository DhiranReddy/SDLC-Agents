import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { authenticate } from "../auth.js";
import { settings } from "../config.js";
import { pool } from "../db.js";
import { GitHubApp, GitHubError, verifyWebhookSignature } from "../github.js";

let appClient: GitHubApp | undefined;

function currentUser(request: FastifyRequest) {
  if (!request.user) throw new Error("Authentication hook did not set a user");
  return request.user;
}

function getGitHubApp(reply: { code: (status: number) => { send: (body: unknown) => unknown } }): GitHubApp | null {
  if (appClient) return appClient;
  try {
    appClient = new GitHubApp(settings);
    return appClient;
  } catch (error) {
    if (error instanceof GitHubError) {
      reply.code(503).send({ detail: error.message });
      return null;
    }
    throw error;
  }
}

async function ownedInstallation(installationId: number, orgId: string) {
  const result = await pool.query(
    `SELECT * FROM github_installations
     WHERE installation_id = $1 AND org_id = $2`,
    [installationId, orgId],
  );
  const record = result.rows[0];
  if (!record) return { error: "not_found" as const };
  if (record.suspended_at || record.removed_at) return { error: "unusable" as const };
  return { record };
}

export async function githubRoutes(app: FastifyInstance): Promise<void> {
  app.get("/github/installations", { preHandler: authenticate }, async (request) => {
    const current = currentUser(request);
    const result = await pool.query(
      `SELECT id, installation_id, account_login, account_type, suspended_at, removed_at, created_at
       FROM github_installations WHERE org_id = $1 ORDER BY created_at DESC`,
      [current.org_id],
    );
    return {
      items: result.rows.map((row) => ({
        ...row,
        is_usable: row.suspended_at === null && row.removed_at === null,
      })),
      install_url: settings.GITHUB_APP_SLUG
        ? `https://github.com/apps/${settings.GITHUB_APP_SLUG}/installations/new`
        : null,
    };
  });

  app.get<{ Querystring: { installation_id?: string; setup_action?: string } }>(
    "/github/callback",
    { preHandler: authenticate },
    async (request, reply) => {
      const query = z.object({
        installation_id: z.coerce.number().int().positive(),
        setup_action: z.string().optional(),
      }).safeParse(request.query);
      if (!query.success) return reply.code(422).send({ detail: "Invalid installation id." });
      const current = currentUser(request);
      const github = getGitHubApp(reply);
      if (!github) return;
      const prior = await pool.query(
        "SELECT * FROM github_installations WHERE installation_id = $1",
        [query.data.installation_id],
      );
      const existing = prior.rows[0];
      if (existing && existing.org_id !== current.org_id) {
        request.log.warn({ orgId: current.org_id, installationId: query.data.installation_id }, "attempted to claim another organization's installation");
        return reply.code(409).send({ detail: "This installation is already bound to another organisation." });
      }
      let details: Record<string, unknown>;
      try {
        details = await github.getInstallation(query.data.installation_id);
      } catch (error) {
        if (!(error instanceof GitHubError)) throw error;
        return reply.code(400).send({ detail: "GitHub did not recognise that installation." });
      }
      const account = (details.account && typeof details.account === "object")
        ? details.account as Record<string, unknown>
        : {};
      let installed;
      if (!existing) {
        installed = await pool.query(
          `INSERT INTO github_installations(id, org_id, installation_id, account_login, account_type)
           VALUES ($1, $2, $3, $4, $5) RETURNING *`,
          [
            randomUUID(), current.org_id, query.data.installation_id,
            typeof account.login === "string" ? account.login : "unknown",
            typeof account.type === "string" ? account.type : null,
          ],
        );
      } else {
        installed = await pool.query(
          `UPDATE github_installations
           SET account_login = $2, account_type = $3, removed_at = NULL, suspended_at = NULL
           WHERE id = $1 RETURNING *`,
          [
            existing.id,
            typeof account.login === "string" ? account.login : existing.account_login,
            typeof account.type === "string" ? account.type : existing.account_type,
          ],
        );
      }
      await pool.query(
        `INSERT INTO audit_log(org_id, actor, action, detail)
         VALUES ($1, $2, 'github.installation.bind', $3)`,
        [current.org_id, current.email, JSON.stringify({
          installation_id: query.data.installation_id,
          setup_action: query.data.setup_action ?? null,
        })],
      );
      const row = installed.rows[0];
      return {
        id: row.id,
        installation_id: row.installation_id,
        account_login: row.account_login,
        account_type: row.account_type,
        is_usable: row.suspended_at === null && row.removed_at === null,
        created_at: row.created_at,
      };
    },
  );

  app.get<{ Params: { installation_id: string } }>(
    "/github/installations/:installation_id/repositories",
    { preHandler: authenticate },
    async (request, reply) => {
      const parsed = z.coerce.number().int().positive().safeParse(request.params.installation_id);
      if (!parsed.success) return reply.code(422).send({ detail: "Invalid installation id." });
      const current = currentUser(request);
      const installation = await ownedInstallation(parsed.data, current.org_id);
      if ("error" in installation) {
        return reply.code(installation.error === "not_found" ? 404 : 409).send({
          detail: installation.error === "not_found"
            ? "Installation not found"
            : "This installation is suspended or removed. Reinstall the app.",
        });
      }
      const github = getGitHubApp(reply);
      if (!github) return;
      let repositories: Record<string, unknown>[];
      try {
        repositories = await github.listRepositories(parsed.data);
      } catch (error) {
        if (!(error instanceof GitHubError)) throw error;
        return reply.code(502).send({ detail: "GitHub API call failed" });
      }
      const onboardedResult = await pool.query<{ full_name: string }>(
        "SELECT repo_owner || '/' || repo_name AS full_name FROM projects WHERE org_id = $1",
        [current.org_id],
      );
      const onboarded = new Set(onboardedResult.rows.map(({ full_name }) => full_name));
      return repositories.map((repository) => {
        const owner = repository.owner as Record<string, unknown> | undefined;
        const fullName = String(repository.full_name ?? "");
        return {
          full_name: fullName,
          owner: String(owner?.login ?? ""),
          name: String(repository.name ?? ""),
          default_branch: String(repository.default_branch ?? "main"),
          private: Boolean(repository.private ?? true),
          already_onboarded: onboarded.has(fullName),
        };
      });
    },
  );

  app.post("/github/webhook", async (request, reply) => {
    if (!settings.GITHUB_APP_WEBHOOK_SECRET) {
      return reply.code(503).send({ detail: "Webhook secret is not configured." });
    }
    const signature = request.headers["x-hub-signature-256"];
    const eventHeader = request.headers["x-github-event"];
    const signatureValue = Array.isArray(signature) ? signature[0] : signature;
    const eventName = Array.isArray(eventHeader) ? eventHeader[0] : eventHeader;
    const body = request.rawBody ?? Buffer.alloc(0);
    if (!verifyWebhookSignature(settings.GITHUB_APP_WEBHOOK_SECRET, body, signatureValue)) {
      request.log.warn({ event: eventName }, "rejected webhook with bad signature");
      return reply.code(401).send({ detail: "Bad signature" });
    }
    if (eventName === "ping") return reply.code(204).send();
    const payload = request.body && typeof request.body === "object"
      ? request.body as Record<string, unknown>
      : {};
    if (eventName === "installation") await handleInstallationEvent(payload, request.log);
    return reply.code(204).send();
  });
}

async function handleInstallationEvent(
  payload: Record<string, unknown>,
  logger: FastifyInstance["log"],
): Promise<void> {
  const action = payload.action;
  const installation = payload.installation as Record<string, unknown> | undefined;
  const installationId = installation?.id;
  if (typeof installationId !== "number") return;
  const result = await pool.query(
    "SELECT id, org_id FROM github_installations WHERE installation_id = $1",
    [installationId],
  );
  const record = result.rows[0];
  if (!record) return;
  const now = new Date();
  if (action === "deleted") {
    await pool.query("UPDATE github_installations SET removed_at = $2 WHERE id = $1", [record.id, now]);
  } else if (action === "suspend") {
    await pool.query("UPDATE github_installations SET suspended_at = $2 WHERE id = $1", [record.id, now]);
  } else if (action === "unsuspend") {
    await pool.query("UPDATE github_installations SET suspended_at = NULL WHERE id = $1", [record.id]);
  } else {
    return;
  }
  await pool.query(
    `INSERT INTO audit_log(org_id, actor, action, detail)
     VALUES ($1, 'github-webhook', $2, $3)`,
    [record.org_id, `github.installation.${action}`, JSON.stringify({ installation_id: installationId })],
  );
  logger.info({ installationId, action }, "GitHub installation updated");
}
