import { createHash } from "node:crypto";
import { z } from "zod";
import { audit } from "../audit.js";
import { inTransaction, pool, type Queryable } from "../db.js";
import { AppError, notFound } from "../errors.js";
import { adminRoles, hasRole, type AuthenticatedUser } from "../models.js";
import { assertProjectRole } from "../projects.js";
import type { FetchLike } from "../http.js";
import type { SubmittedFix } from "../agent/servers/fix.js";
import { requirementsEvidence } from "../runs/review.js";
import { sanitizeSandboxText } from "../runs/workspace.js";
import { scanText } from "../secretscan.js";
import { refreshReadiness } from "./readiness.js";
import { evaluateQuality } from "../quality/service.js";

export const bundleInput = z.object({
  version: z.string().trim().min(1).max(200),
  environment: z.string().trim().min(1).max(100),
  run_ids: z.array(z.string().uuid()).min(1).max(20).refine((ids) => new Set(ids).size === ids.length, "Duplicate runs are not allowed"),
  deployment_checks: z.array(z.string().trim().min(1).max(500)).min(1).max(20),
  rollback_instructions: z.string().trim().min(10).max(4000),
});
const safe = (value: string, limit = 4000) => scanText(value).length ? "[REDACTED: possible credential]" : sanitizeSandboxText(value).slice(0, limit);
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
interface SourceRow {
  id: string; status: string; commit_sha: string | null; pr_number: number | null;
  ticket_snapshot: { title: string; ticket_id: string; acceptance_criteria: string | null };
  summary: string | null; submitted_fix: SubmittedFix | null; changed_files: Array<{ path: string }>;
  check_results: Array<{ name: string; status: string }>;
}
async function projectAccess(user: AuthenticatedUser, projectId: string, write = false) {
  const project = await pool.query("SELECT 1 FROM projects WHERE id=$1 AND org_id=$2", [projectId, user.org_id]);
  if (!project.rowCount) throw notFound("Project not found");
  if (write) await assertProjectRole(user, projectId, "push");
}
async function sources(user: AuthenticatedUser, projectId: string, ids: string[], db: Queryable = pool, lock = false) {
  const result = await db.query<SourceRow>(
    `SELECT id,status,commit_sha,pr_number,ticket_snapshot,summary,submitted_fix,changed_files,check_results
     FROM agent_runs WHERE org_id=$1 AND project_id=$2 AND id=ANY($3::uuid[]) ORDER BY id ${lock ? "FOR SHARE" : ""}`,
    [user.org_id, projectId, ids]);
  if (result.rows.length !== ids.length) throw notFound("One or more selected runs were not found in this project");
  if (result.rows.some((row) => row.status !== "merged" || !row.pr_number || !row.commit_sha)) {
    throw new AppError(409, "Release bundles require merged runs with pull-request and commit evidence");
  }
  return result.rows.map((row) => ({
    run_id: row.id, commit_sha: row.commit_sha!.toLowerCase(), pr_number: row.pr_number!,
    ticket_id: safe(row.ticket_snapshot.ticket_id, 200), title: safe(row.ticket_snapshot.title, 500),
    summary: safe(row.summary ?? "No implementation summary recorded."),
    requirements: requirementsEvidence(row.ticket_snapshot.acceptance_criteria, row.submitted_fix, row.changed_files, row.check_results).items.map((item) => ({
      criterion: safe(item.criterion, 500), status: item.status,
      tests: item.test_paths.slice(0, 20).map((path) => safe(path, 300)), test_check: item.test_check,
    })),
    checks: row.check_results.slice(0, 30).map((check) => ({ name: safe(check.name, 100), status: safe(check.status, 50) })),
  }));
}
type BundleSource = Awaited<ReturnType<typeof sources>>[number];
export interface BundleContent {
  source_runs: BundleSource[];
  deployment_checks: string[];
  rollback_instructions: string;
  notice: string;
}
interface BundleRow {
  id: string; version: string; environment: string; status: "draft" | "published";
  content: BundleContent; content_hash: string; source_hash: string; created_at: Date; published_at: Date | null;
}
function out(row: BundleRow) {
  const lines = [
    `# ${row.version} (${row.environment})`, "", row.content.notice, "",
    ...row.content.source_runs.flatMap((source) => [
      `## ${source.title}`, `Run: ${source.run_id} | PR #${source.pr_number} | Commit: ${source.commit_sha} | Ticket: ${source.ticket_id}`,
      source.summary, ...source.requirements.map((item) => `- [${item.status}] ${item.criterion} (test command: ${item.test_check}; ${item.tests.join(", ") || "no test references"})`),
      ...source.checks.map((check) => `- Check ${check.name}: ${check.status}`), "",
    ]),
    "## Deployment checks (operator confirmation)", ...row.content.deployment_checks.map((check) => `- ${check}`),
    "", "## Rollback instructions", row.content.rollback_instructions,
  ];
  return { ...row, created_at: row.created_at.toISOString(), published_at: row.published_at?.toISOString() ?? null, markdown: lines.join("\n") };
}
export async function listBundles(user: AuthenticatedUser, projectId: string) {
  await projectAccess(user, projectId);
  const result = await pool.query<BundleRow>("SELECT * FROM release_bundles WHERE org_id=$1 AND project_id=$2 ORDER BY created_at DESC LIMIT 50", [user.org_id, projectId]);
  return result.rows.map(out);
}
export async function draftBundle(user: AuthenticatedUser, projectId: string, body: z.infer<typeof bundleInput>) {
  await projectAccess(user, projectId, true);
  const input = bundleInput.parse(body);
  const sourceRuns = await sources(user, projectId, input.run_ids);
  const content: BundleContent = {
    source_runs: sourceRuns, deployment_checks: input.deployment_checks.map((check) => safe(check, 500)),
    rollback_instructions: safe(input.rollback_instructions),
    notice: "Internal release bundle, not a deployment or an external GitHub release. Imported checks and requirement claims are evidence, not proof of semantic correctness. Checklists and rollback guidance are operator supplied.",
  };
  const row = await inTransaction(async (db) => {
    const saved = await db.query<BundleRow>(
      `INSERT INTO release_bundles(org_id,project_id,version,environment,content,content_hash,source_hash,created_by_id)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [user.org_id, projectId, safe(input.version, 200), safe(input.environment, 100), JSON.stringify(content), digest(content), digest(sourceRuns), user.id]);
    await audit(user.org_id, user.email, "release_bundle.draft", { project_id: projectId, bundle_id: saved.rows[0].id }, db);
    return saved.rows[0];
  });
  return out(row);
}
export async function publishBundle(user: AuthenticatedUser, projectId: string, bundleId: string,
  input: { approved: boolean; checks_confirmed: boolean; content_hash: string }, fetchImpl?: FetchLike) {
  await projectAccess(user, projectId, true);
  if (!hasRole(user.role, adminRoles)) throw new AppError(403, "Only Super admins can publish release bundles");
  if (!input.approved || !input.checks_confirmed) throw new AppError(400, "Explicit publication and deployment-check confirmation are required");
  const saved = await pool.query<BundleRow>("SELECT * FROM release_bundles WHERE id=$1 AND org_id=$2 AND project_id=$3", [bundleId, user.org_id, projectId]);
  const bundle = saved.rows[0];
  if (!bundle) throw notFound("Release bundle not found");
  if (bundle.status !== "draft" || input.content_hash !== bundle.content_hash) throw new AppError(409, "The bundle changed or was already published");
  for (const source of bundle.content.source_runs) {
    const readiness = await refreshReadiness(user, source.run_id, fetchImpl);
    if (!readiness.merged || readiness.head_sha !== source.commit_sha || readiness.status !== "ready") {
      throw new AppError(409, `Run ${source.run_id} is stale or not ready. Refresh its evidence and draft a new bundle.`);
    }
  }
  const published = await inTransaction(async (db) => {
    await db.query("SELECT id FROM projects WHERE id=$1 AND org_id=$2 FOR UPDATE", [projectId, user.org_id]);
    const membership = await db.query<{ role: string }>(
      `SELECT m.role FROM team_memberships m JOIN users u ON u.id=m.user_id
       WHERE m.org_id=$1 AND m.user_id=$2 AND m.is_active AND u.is_active FOR SHARE OF m,u`, [user.org_id, user.id]);
    if (membership.rows[0]?.role !== "super_admin") throw new AppError(403, "Current Super admin membership is required");
    await assertProjectRole(user, projectId, "push", db);
    for (const source of bundle.content.source_runs) {
      const quality = await evaluateQuality(user.org_id, projectId, source.commit_sha, db);
      if (quality.status === "failed") throw new AppError(409, "Quality policy no longer permits publication");
    }
    const currentSources = await sources(user, projectId, bundle.content.source_runs.map((source) => source.run_id), db, true);
    if (digest(currentSources) !== bundle.source_hash) throw new AppError(409, "Source evidence changed; draft a new bundle");
    const result = await db.query<BundleRow>(
      `UPDATE release_bundles SET status='published',published_by_id=$4,published_at=now()
       WHERE id=$1 AND org_id=$2 AND project_id=$3 AND status='draft' AND content_hash=$5 RETURNING *`,
      [bundleId, user.org_id, projectId, user.id, input.content_hash]);
    if (!result.rows[0]) throw new AppError(409, "Another decision already published this bundle");
    await audit(user.org_id, user.email, "release_bundle.publish", { project_id: projectId, bundle_id: bundleId, content_hash: input.content_hash }, db);
    return result.rows[0];
  });
  return out(published);
}
