import { createPrivateKey } from "node:crypto";
import { SignJWT } from "jose";
import { audit } from "../audit.js";
import { settings } from "../config.js";
import { pool } from "../db.js";
import { AppError, conflict, forbidden, notConfigured, notFound } from "../errors.js";
import { requestJson, type FetchLike } from "../http.js";
import type { AuthenticatedUser } from "../models.js";
import type { RepositoryRef } from "../scm/repository-url.js";
import { getAccessToken, getUserConnection } from "./service.js";

interface Installation {
  installation_id: string;
  account_id: string;
  account_login: string;
  account_type: "User" | "Organization";
}

const headers = (token: string) => ({
  Authorization: `Bearer ${token}`,
  Accept: "application/vnd.github+json",
  "X-GitHub-Api-Version": "2022-11-28",
});

export function appConfigured(): boolean {
  return Boolean(settings.GITHUB_APP_ID && settings.GITHUB_APP_PRIVATE_KEY && settings.GITHUB_APP_SLUG);
}

function requireApp(): void {
  if (!appConfigured()) throw notConfigured("github_app.id / github_app.slug / github_app.private_key");
}

async function appJwt(): Promise<string> {
  requireApp();
  try {
    const key = createPrivateKey(settings.GITHUB_APP_PRIVATE_KEY!.replace(/\\n/g, "\n"));
    const now = Math.floor(Date.now() / 1000);
    return await new SignJWT({}).setProtectedHeader({ alg: "RS256" })
      .setIssuedAt(now - 60).setExpirationTime(now + 540).setIssuer(settings.GITHUB_APP_ID!).sign(key);
  } catch {
    throw new AppError(503, "GitHub App private key is invalid; configure the RSA private key");
  }
}

export async function getInstallation(orgId: string): Promise<Installation | null> {
  const result = await pool.query<Installation>(
    `SELECT installation_id::text, account_id::text, account_login, account_type
     FROM github_app_installations WHERE org_id = $1`, [orgId],
  );
  return result.rows[0] ?? null;
}

export async function appStatus(orgId: string) {
  return {
    configured: appConfigured(),
    install_url: appConfigured() ? `https://github.com/apps/${encodeURIComponent(settings.GITHUB_APP_SLUG!)}/installations/new` : null,
    installation: await getInstallation(orgId),
  };
}

/** Verify the connected OAuth identity owns the personal account or is an active organization admin. */
export async function associateInstallation(user: AuthenticatedUser, installationId: string, fetchImpl?: FetchLike) {
  const connection = await getUserConnection(user.id, "github");
  const { token } = await getAccessToken(connection.id, fetchImpl);
  const jwt = await appJwt();
  const installation = await requestJson<{ id: number; account: { id: number; login: string; type: string } | null; suspended_at: string | null }>(
    "GitHub", "read the App installation", `https://api.github.com/app/installations/${encodeURIComponent(installationId)}`,
    { headers: headers(jwt), fetchImpl },
  );
  const account = installation.account;
  if (String(installation.id) !== installationId || !account || installation.suspended_at ||
      !["User", "Organization"].includes(account.type)) {
    throw forbidden("This GitHub App installation is unavailable or unsupported");
  }
  const me = await requestJson<{ id: number; login: string }>("GitHub", "verify your identity",
    "https://api.github.com/user", { headers: headers(token), fetchImpl });
  if (account.type === "User") {
    if (me.id !== account.id) throw forbidden("Only the GitHub account owner can associate this installation");
  } else {
    const membership = await requestJson<{ role: string; state: string }>("GitHub", "verify organization administration",
      `https://api.github.com/user/memberships/orgs/${encodeURIComponent(account.login)}`,
      { headers: headers(token), fetchImpl }).catch((error: unknown) => {
      if ([401, 403, 404].includes((error as { statusCode?: number }).statusCode ?? 0)) {
        throw forbidden("Cannot verify GitHub organization ownership. Reconnect GitHub with read:org and grant organization access.");
      }
      throw error;
    });
    if (membership.role !== "admin" || membership.state !== "active") {
      throw forbidden("An active GitHub organization owner must associate this installation");
    }
  }
  try {
    await pool.query(
      `INSERT INTO github_app_installations (org_id, installation_id, account_id, account_login, account_type)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (org_id) DO UPDATE SET installation_id = EXCLUDED.installation_id,
         account_id = EXCLUDED.account_id, account_login = EXCLUDED.account_login, account_type = EXCLUDED.account_type`,
      [user.org_id, installationId, account.id, account.login, account.type],
    );
  } catch (error) {
    if ((error as { code?: string }).code === "23505") throw conflict("This GitHub App installation is already associated with another team");
    throw error;
  }
  await audit(user.org_id, user.email, "github_app.connect", { installation_id: installationId, account: account.login });
  return appStatus(user.org_id);
}

export async function removeInstallation(user: AuthenticatedUser) {
  const result = await pool.query("DELETE FROM github_app_installations WHERE org_id = $1 RETURNING installation_id::text", [user.org_id]);
  if (!result.rowCount) throw notFound("No GitHub App installation is associated with this team");
  await audit(user.org_id, user.email, "github_app.disconnect", { installation_id: result.rows[0].installation_id });
}

async function issueToken(installation: Installation, repositories: string[] | undefined, fetchImpl?: FetchLike) {
  const jwt = await appJwt();
  return requestJson<{ token: string; expires_at: string; repositories?: Array<{ full_name: string }> }>(
    "GitHub", "create an installation token",
    `https://api.github.com/app/installations/${encodeURIComponent(installation.installation_id)}/access_tokens`,
    { headers: headers(jwt), json: repositories ? { repositories } : { permissions: { metadata: "read" } }, fetchImpl },
  );
}

export async function repositoryAppToken(orgId: string, ref: RepositoryRef, fetchImpl?: FetchLike): Promise<string> {
  const installation = await getInstallation(orgId);
  if (!installation) throw new AppError(412, "The team's GitHub App installation is disconnected; reconnect it");
  if (ref.provider !== "github" || installation.account_login.toLowerCase() !== ref.owner.toLowerCase()) {
    throw forbidden("Repository does not belong to this GitHub App installation");
  }
  const result = await issueToken(installation, [ref.name], fetchImpl);
  const expected = `${ref.owner}/${ref.name}`.toLowerCase();
  if (!result.token || !Number.isFinite(Date.parse(result.expires_at)) || Date.parse(result.expires_at) <= Date.now() ||
      !result.repositories || result.repositories.length !== 1 || result.repositories[0].full_name.toLowerCase() !== expected) {
    throw new AppError(502, "GitHub did not issue a token restricted to the requested repository");
  }
  return result.token;
}

export async function installationRepositories(orgId: string, fetchImpl?: FetchLike) {
  const installation = await getInstallation(orgId);
  if (!installation) throw new AppError(412, "The team's GitHub App installation is disconnected");
  const token = await issueToken(installation, undefined, fetchImpl);
  if (!token.token || !Number.isFinite(Date.parse(token.expires_at)) || Date.parse(token.expires_at) <= Date.now()) {
    throw new AppError(502, "GitHub returned an invalid installation token");
  }
  const items: Array<{
    full_name: string; html_url: string; default_branch?: string; private: boolean;
    owner?: { login?: string }; description?: string | null; language?: string | null;
    pushed_at?: string | null; updated_at?: string | null; archived?: boolean; permissions?: { push?: boolean };
  }> = [];
  let truncated = false;
  for (let page = 1; page <= 10; page++) {
    const result = await requestJson<{ repositories: typeof items }>("GitHub", "list installation repositories",
      `https://api.github.com/installation/repositories?per_page=100&page=${page}`, { headers: headers(token.token), fetchImpl });
    items.push(...result.repositories);
    if (result.repositories.length < 100) break;
    if (page === 10) truncated = true;
  }
  return { items, truncated, installation };
}
