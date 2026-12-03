import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { audit } from "../audit.js";
import { settings } from "../config.js";
import { pool } from "../db.js";
import { storeArtifact } from "../evidence/service.js";
import { AppError, conflict, forbidden, notFound } from "../errors.js";
import { hasRole, pushRoles, type AuthenticatedUser, type UserRole } from "../models.js";
import { assertProjectRole, loadProject, scmClientFor, type RepositoryRow } from "../projects.js";
import { cloneRepository, git, headSha, type GitAuth } from "../repo.js";
import { cloneUrl, gitAuthHeader } from "../scm/client.js";
import { scanText } from "../secretscan.js";
import { emitRunEvent } from "../runs/events.js";
import { sanitizeSandboxText } from "../runs/workspace.js";
import { DockerPreviewEngine, type PreviewEngine } from "./docker-preview.js";

export const previewInput = z.object({
  approved: z.literal(true), commit_sha: z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/),
  command: z.string().trim().min(1).max(2000), port: z.number().int().min(1024).max(65535),
  ttl_minutes: z.number().int().min(5).max(30).default(15),
});
export const browserInput = z.object({ approved: z.literal(true), path: z.string().max(1000).default("/") });
export interface PreviewRow {
  id: string; run_id: string; org_id: string; commit_sha: string; status: "starting" | "ready" | "failed" | "stopped" | "expired";
  command: string; port: number; container_id: string | null; error: string | null;
  created_at: Date; expires_at: Date; browser_checked_at: Date | null; browser_status: "running" | "passed" | "failed" | null;
}
const engine = new DockerPreviewEngine();
const safe = (text: string) => scanText(text).length ? "[REDACTED: possible credential]" : sanitizeSandboxText(text).slice(0, 2000);
const digest = (token: string) => createHash("sha256").update(token).digest("hex");
export function previewOrigin(id: string, template = settings.WORKSPACE_PREVIEW_ORIGIN): string {
  if (!template || template.split("{id}").length !== 2) throw new AppError(503, "Configure WORKSPACE_PREVIEW_ORIGIN with one {id} hostname label on a dedicated preview origin");
  const url = new URL(template.replace("{id}", id));
  if (!url.hostname.startsWith(id + ".") || url.pathname !== "/" || url.search || url.hash || url.username || url.password ||
    !["http:", "https:"].includes(url.protocol) || (url.protocol !== "https:" && (settings.ENVIRONMENT !== "development" || !url.hostname.endsWith(".localhost")))) {
    throw new AppError(503, "Preview origin must use a unique {id} subdomain, HTTPS (except development .localhost), and no path or credentials");
  }
  if ([settings.APP_PUBLIC_URL, settings.APP_FRONTEND_URL].some((app) => new URL(app).hostname === url.hostname)) throw new AppError(503, "Preview and application origins must be separate");
  return url.origin;
}
export function resourcePath(value: string): string {
  if (!value.startsWith("/") || value.startsWith("//") || [...value].some((char) => char === "\\" || char.charCodeAt(0) <= 32 || char.charCodeAt(0) === 127)) throw new AppError(422, "Preview path must be a relative absolute-path reference without control characters");
  let decoded: string;
  try { decoded = decodeURIComponent(value); }
  catch (error) {
    if (error instanceof URIError) throw new AppError(422, "Invalid preview path encoding");
    throw error;
  }
  if (decoded.startsWith("//") || [...decoded].some((char) => char === "\\" || char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) throw new AppError(422, "Invalid encoded preview path");
  return value;
}
const output = (row: PreviewRow) => ({
  id: row.id, run_id: row.run_id, commit_sha: row.commit_sha, status: row.status,
  command: safe(row.command), port: row.port, error: row.error ? safe(row.error) : null,
  created_at: row.created_at.toISOString(), expires_at: row.expires_at.toISOString(),
  browser_status: row.browser_status, browser_checked_at: row.browser_checked_at?.toISOString() ?? null,
});
async function ownedRun(user: AuthenticatedUser, runId: string) {
  const run = await pool.query<{ project_id: string; commit_sha: string | null; branch: string | null; base_branch: string; status: string }>(
    "SELECT project_id,commit_sha,branch,base_branch,status FROM agent_runs WHERE id=$1 AND org_id=$2", [runId, user.org_id]);
  if (!run.rows[0]) throw notFound("Run not found");
  return run.rows[0];
}
async function currentWriter(user: AuthenticatedUser, projectId: string) {
  const membership = await pool.query<{ role: UserRole }>(
    `SELECT m.role FROM team_memberships m JOIN users u ON u.id=m.user_id
     WHERE m.user_id=$1 AND m.org_id=$2 AND m.is_active AND u.is_active`, [user.id, user.org_id]);
  const role = membership.rows[0]?.role;
  if (!role || !hasRole(role, pushRoles)) throw forbidden("Project push permission is required for preview execution");
  const current = { ...user, role };
  await assertProjectRole(current, projectId, "push");
  return current;
}
async function ownedPreview(user: AuthenticatedUser, runId: string, previewId: string) {
  await ownedRun(user, runId);
  const row = (await pool.query<PreviewRow>("SELECT * FROM workspace_previews WHERE id=$1 AND run_id=$2 AND org_id=$3", [previewId, runId, user.org_id])).rows[0];
  if (!row) throw notFound("Preview not found");
  return row;
}
export async function previewStatus(user: AuthenticatedUser, runId: string, runtime: PreviewEngine = engine) {
  await ownedRun(user, runId);
  const current = (await pool.query<PreviewRow>("SELECT * FROM workspace_previews WHERE run_id=$1 AND org_id=$2 ORDER BY created_at DESC LIMIT 1", [runId, user.org_id])).rows[0];
  const reason = !settings.WORKSPACE_PREVIEW_ORIGIN ? "Private preview gateway is not configured" : await runtime.unavailableReason();
  return { enabled: !reason, reason, current: current ? output({ ...current, status: current.expires_at <= new Date() && ["starting", "ready"].includes(current.status) ? "expired" : current.status }) : null };
}
type Dependencies = { engine?: PreviewEngine; repositoryAccess?: (repository: RepositoryRow) => Promise<{ remote: string; auth?: GitAuth }> };
export async function startPreview(user: AuthenticatedUser, runId: string, raw: unknown, dependencies: Dependencies = {}) {
  const input = previewInput.parse(raw);
  previewOrigin(randomUUID());
  if (scanText(input.command).length) throw new AppError(422, "Do not include credentials in a preview command");
  const runtime = dependencies.engine ?? engine;
  const run = await ownedRun(user, runId);
  await currentWriter(user, run.project_id);
  if (!run.branch || run.commit_sha !== input.commit_sha || !["ready_for_test", "pr_raised", "merged", "closed"].includes(run.status)) {
    throw conflict("Preview requires this run's current published commit; prepared/uncommitted or active work cannot be previewed");
  }
  const unavailable = await runtime.unavailableReason();
  if (unavailable) throw new AppError(503, `${unavailable}. Preview execution is never simulated or run on the host.`);
  await cleanupPreviews(runtime);
  const id = randomUUID();
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    await db.query("SELECT id FROM orgs WHERE id=$1 FOR UPDATE", [user.org_id]);
    const active = await db.query("SELECT id,run_id FROM workspace_previews WHERE org_id=$1 AND status IN ('starting','ready')", [user.org_id]);
    if (active.rows.some((row) => row.run_id === runId)) throw conflict("Stop the existing preview before starting another");
    if (active.rowCount !== null && active.rowCount >= 2) throw conflict("This team already has two active previews");
    await db.query(
      `INSERT INTO workspace_previews(id,run_id,org_id,created_by_id,commit_sha,status,command,port,expires_at)
       VALUES($1,$2,$3,$4,$5,'starting',$6,$7,now()+make_interval(mins=>$8))`,
      [id, runId, user.org_id, user.id, input.commit_sha, input.command, input.port, input.ttl_minutes]);
    await db.query("COMMIT");
  } catch (error) { await db.query("ROLLBACK"); throw error; }
  finally { db.release(); }
  const temporary = await mkdtemp(path.join(os.tmpdir(), `sdlc-preview-${id}-`));
  let container: string | null = null;
  try {
    await emitRunEvent(runId, "preview", "Preparing a separate, explicitly approved preview of the published commit.", { data: { preview_id: id, commit_sha: input.commit_sha } });
    const { project, repository } = await loadProject(run.project_id);
    const access = dependencies.repositoryAccess ? await dependencies.repositoryAccess(repository) : await (async () => {
      const scm = await scmClientFor(repository);
      return { remote: cloneUrl(scm.ref), auth: { header: gitAuthHeader(scm.ref, scm.token) } };
    })();
    const root = path.join(temporary, "repo");
    await cloneRepository(access.remote, root, { branch: run.base_branch, auth: access.auth });
    if (await headSha(root) !== input.commit_sha) {
      await git(["fetch", "--depth", "1", "origin", input.commit_sha], root, { auth: access.auth });
      await git(["checkout", "--detach", input.commit_sha], root);
    }
    if (await headSha(root) !== input.commit_sha) throw conflict("Cannot reproduce the exact approved commit");
    container = await runtime.create(root, project.run_config, { command: input.command, port: input.port, ttl: input.ttl_minutes * 60, previewId: id, runId }, async (created) => {
      container = created;
      const saved = await pool.query("UPDATE workspace_previews SET container_id=$2 WHERE id=$1 AND status='starting' AND expires_at>now()", [id, created]);
      if (!saved.rowCount) throw conflict("Preview was stopped or expired during creation");
    });
    await currentWriter(user, run.project_id);
    const ready = await pool.query<PreviewRow>(
      `UPDATE workspace_previews SET status='ready' WHERE id=$1 AND status='starting' AND expires_at>now()
       AND EXISTS(SELECT 1 FROM agent_runs WHERE id=$2 AND commit_sha=$3) RETURNING *`, [id, runId, input.commit_sha]);
    if (!ready.rowCount) throw conflict("Preview source changed, expired or was stopped before becoming ready");
    await audit(user.org_id, user.email, "workspace.preview.start", { run_id: runId, preview_id: id, commit_sha: input.commit_sha });
    return output(ready.rows[0]);
  } catch (error) {
    if (container) await runtime.destroy(container, id);
    await pool.query("UPDATE workspace_previews SET status='failed',error=$2 WHERE id=$1 AND status='starting'", [id, safe(error instanceof Error ? error.message : String(error))]);
    throw error;
  } finally { await rm(temporary, { recursive: true, force: true }); }
}
export async function stopPreview(user: AuthenticatedUser, runId: string, previewId: string, runtime: PreviewEngine = engine) {
  const run = await ownedRun(user, runId);
  await currentWriter(user, run.project_id);
  const row = await ownedPreview(user, runId, previewId);
  if (row.container_id) await runtime.destroy(row.container_id, row.id);
  await pool.query("UPDATE workspace_previews SET status='stopped' WHERE id=$1", [row.id]);
  await pool.query("DELETE FROM workspace_preview_grants WHERE preview_id=$1", [row.id]);
  await audit(user.org_id, user.email, "workspace.preview.stop", { run_id: runId, preview_id: row.id });
  return { stopped: true as const };
}
export async function previewLink(user: AuthenticatedUser, runId: string, previewId: string) {
  const row = await ownedPreview(user, runId, previewId);
  if (row.status !== "ready" || row.expires_at <= new Date()) throw conflict("Preview is not ready or has expired");
  const token = randomBytes(32).toString("base64url");
  await pool.query("DELETE FROM workspace_preview_grants WHERE preview_id=$1 AND session_id=$2", [row.id, user.session_id]);
  await pool.query(
    `INSERT INTO workspace_preview_grants(token_hash,preview_id,user_id,session_id,expires_at)
     VALUES($1,$2,$3,$4,LEAST($5,now()+interval '5 minutes'))`, [digest(token), row.id, user.id, user.session_id, row.expires_at]);
  return { url: `${previewOrigin(row.id)}/?__workspace_ticket=${token}`, expires_in_seconds: Math.max(0, Math.min(300, Math.floor((row.expires_at.getTime() - Date.now()) / 1000))) };
}
export async function authorizePreview(previewId: string, token: string, redeem: boolean) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw forbidden("Preview grant is missing or invalid");
  const result = await pool.query<PreviewRow>(
    `SELECT p.* FROM workspace_preview_grants g JOIN workspace_previews p ON p.id=g.preview_id
     JOIN auth_sessions s ON s.id=g.session_id JOIN users u ON u.id=g.user_id
     JOIN team_memberships m ON m.user_id=u.id AND m.org_id=p.org_id
     JOIN agent_runs r ON r.id=p.run_id AND r.org_id=p.org_id
     WHERE g.token_hash=$1 AND p.id=$2 AND p.status='ready' AND p.expires_at>now() AND g.expires_at>now()
       AND s.user_id=u.id AND s.revoked_at IS NULL AND s.expires_at>now() AND u.is_active AND m.is_active
       AND r.commit_sha=p.commit_sha AND ${redeem ? "g.redeemed_at IS NULL" : "g.redeemed_at IS NOT NULL"}`, [digest(token), previewId]);
  if (!result.rows[0]) throw forbidden("Preview grant expired, was revoked, or its source changed");
  if (redeem) {
    const consumed = await pool.query("UPDATE workspace_preview_grants SET redeemed_at=now() WHERE token_hash=$1 AND redeemed_at IS NULL AND expires_at>now()", [digest(token)]);
    if (!consumed.rowCount) throw forbidden("Preview ticket was already used");
  }
  return result.rows[0];
}
export async function verifyPreview(user: AuthenticatedUser, runId: string, previewId: string, raw: z.input<typeof browserInput>, runtime: PreviewEngine = engine) {
  const input = browserInput.parse(raw);
  const resource = resourcePath(input.path);
  const run = await ownedRun(user, runId);
  await currentWriter(user, run.project_id);
  const row = await ownedPreview(user, runId, previewId);
  if (row.status !== "ready" || !row.container_id || row.expires_at <= new Date() || row.commit_sha !== run.commit_sha) throw conflict("A current, ready preview is required");
  const claimed = await pool.query<{ browser_started_at: Date }>(
    `UPDATE workspace_previews SET browser_status='running',browser_started_at=date_trunc('milliseconds',clock_timestamp())
     WHERE id=$1 AND (browser_status IS DISTINCT FROM 'running' OR browser_started_at<now()-interval '3 minutes')
     RETURNING browser_started_at`, [row.id]);
  if (!claimed.rowCount) throw conflict("Browser verification is already running");
  const claim = claimed.rows[0].browser_started_at;
  try {
    const result = await runtime.verify(row.container_id, row.id, row.port, resource);
    await currentWriter(user, run.project_id);
    const liveClaim = await pool.query(
      `SELECT id FROM workspace_previews WHERE id=$1 AND browser_started_at=$2 AND browser_status='running'
       AND status='ready' AND expires_at>now()`, [row.id, claim]);
    if (!liveClaim.rowCount) throw conflict("Browser verification claim expired or preview was stopped");
    const { screenshots, ...report } = result;
    const passed = result.viewports.every((view) => view.http_status !== null && view.http_status >= 200 && view.http_status < 400 &&
      !view.console_errors.length && !view.violations.length && !view.horizontal_overflow && !view.blocked_origins.length);
    const artifacts: Array<{ id: string }> = [];
    for (const screenshot of screenshots) artifacts.push(await storeArtifact(runId, {
      commit_sha: row.commit_sha, kind: "screenshot", name: screenshot.name, mime_type: "image/png", data: Buffer.from(screenshot.data, "base64"),
    }));
    artifacts.push(await storeArtifact(runId, { commit_sha: row.commit_sha, kind: "browser_report", name: "browser-report.json", mime_type: "application/json",
      data: Buffer.from(JSON.stringify({ ...report, passed, commit_sha: row.commit_sha, checked_at: new Date().toISOString(), notice: "Actual isolated browser checks; not proof of all application behavior. Screenshots may contain sensitive project content." })) }));
    const completed = await pool.query(
      `UPDATE workspace_previews SET browser_status=$2,browser_checked_at=now(),error=NULL
       WHERE id=$1 AND browser_started_at=$3 AND status='ready' AND expires_at>now()`,
      [row.id, passed ? "passed" : "failed", claim]);
    if (!completed.rowCount) throw conflict("Preview stopped or expired before recording browser completion");
    await emitRunEvent(runId, "browser_verification", `Isolated desktop/mobile browser checks ${passed ? "passed" : "failed"}.`, { data: { preview_id: row.id, commit_sha: row.commit_sha, passed, artifacts } });
    await audit(user.org_id, user.email, "workspace.browser.verify", { run_id: runId, preview_id: row.id, passed });
    return { passed, artifacts, ...report };
  } catch (error) {
    await pool.query("UPDATE workspace_previews SET browser_status='failed',browser_checked_at=now(),error=$2 WHERE id=$1 AND browser_started_at=$3",
      [row.id, safe(error instanceof Error ? error.message : String(error)), claim]);
    throw error;
  }
}
export async function cleanupPreviews(runtime: PreviewEngine = engine) {
  const expired = await pool.query<PreviewRow>("SELECT * FROM workspace_previews WHERE expires_at<=now() AND status IN ('starting','ready')");
  for (const row of expired.rows) {
    if (row.container_id) await runtime.destroy(row.container_id, row.id);
    await pool.query("UPDATE workspace_previews SET status='expired' WHERE id=$1 AND expires_at<=now()", [row.id]);
  }
  await pool.query("DELETE FROM workspace_preview_grants WHERE expires_at<=now()");
}
export { engine as previewEngine };
