import { z } from "zod";
import { audit } from "../audit.js";
import { inTransaction, pool } from "../db.js";
import { AppError, notFound } from "../errors.js";
import type { FetchLike } from "../http.js";
import { hasRole, adminRoles, pushRoles, type AuthenticatedUser } from "../models.js";
import { assertProjectRole, loadProject, scmClientFor } from "../projects.js";
import { GitHubActions } from "./github-actions.js";

export const deliveryConfigSchema = z.object({
  workflow: z.string().regex(/^(?:[1-9]\d*|[A-Za-z0-9][A-Za-z0-9_.-]*\.ya?ml)$/),
  environments: z
    .array(
      z
        .string()
        .trim()
        .regex(/^[A-Za-z0-9][A-Za-z0-9 _.-]{0,99}$/),
    )
    .min(1)
    .max(10),
});
export const deliveryInputSchema = z.object({
  operation: z.enum(["deploy", "rollback", "health_check"]),
  environment: z.string().trim().min(1).max(100),
  version: z.string().trim().min(1).max(200),
  commit_sha: z.string().regex(/^[0-9a-f]{40}$/i),
});
type DeliveryInput = z.infer<typeof deliveryInputSchema>;
type DeliveryConfig = z.infer<typeof deliveryConfigSchema>;
interface ConfigRow {
  delivery_config: DeliveryConfig | null;
  delivery_revision: number;
}
interface Action extends DeliveryInput {
  id: string;
  org_id: string;
  project_id: string;
  config_revision: number;
  repository_url: string;
  workflow_id: string;
  workflow_ref: string;
  workflow_sha: string;
  status: "pending" | "dispatching" | "queued" | "in_progress" | "completed" | "unknown" | "cancelled";
  provider_run_id: string | null;
  provider_url: string | null;
  conclusion: string | null;
  error: string | null;
  requested_by_id: string | null;
  approved_by_id: string | null;
  created_at: Date;
  updated_at: Date;
}

function out(row: Action) {
  return { ...row, created_at: row.created_at.toISOString(), updated_at: row.updated_at.toISOString() };
}

async function config(orgId: string, projectId: string): Promise<ConfigRow> {
  const result = await pool.query<ConfigRow>("SELECT delivery_config, delivery_revision FROM projects WHERE id = $1 AND org_id = $2", [projectId, orgId]);
  if (!result.rows[0]) throw notFound("Project not found");
  return result.rows[0];
}

async function access(user: AuthenticatedUser, projectId: string, admin = false) {
  if (!hasRole(user.role, admin ? adminRoles : pushRoles))
    throw new AppError(403, admin ? "Only a Super admin can approve delivery actions" : "Delivery actions require branch-push permission");
  await assertProjectRole(user, projectId, "push");
}

async function client(projectId: string, fetchImpl?: FetchLike) {
  const { project, repository } = await loadProject(projectId);
  if (repository.provider !== "github") throw new AppError(412, "Delivery workflows currently support GitHub Actions only");
  const scm = await scmClientFor(repository, fetchImpl);
  return { project, scm: scm.client, actions: new GitHubActions(scm.ref, scm.token, fetchImpl) };
}

async function action(orgId: string, projectId: string, actionId: string): Promise<Action> {
  const result = await pool.query<Action>("SELECT * FROM delivery_actions WHERE id = $1 AND project_id = $2 AND org_id = $3", [actionId, projectId, orgId]);
  if (!result.rows[0]) throw notFound("Delivery request not found");
  return result.rows[0];
}

export async function getDeliveryConfig(orgId: string, projectId: string) {
  const saved = await config(orgId, projectId);
  return { config: saved.delivery_config, revision: saved.delivery_revision };
}

export async function saveDeliveryConfig(user: AuthenticatedUser, projectId: string, input: DeliveryConfig, fetchImpl?: FetchLike) {
  await access(user, projectId, true);
  const parsed = deliveryConfigSchema.parse(input);
  const { actions } = await client(projectId, fetchImpl);
  await actions.workflow(parsed.workflow);
  await pool.query("UPDATE projects SET delivery_config = $3, delivery_revision = delivery_revision + 1 WHERE id = $1 AND org_id = $2", [
    projectId,
    user.org_id,
    JSON.stringify(parsed),
  ]);
  await audit(user.org_id, user.email, "delivery.configure", { project_id: projectId, ...parsed });
  return getDeliveryConfig(user.org_id, projectId);
}

export async function listDeliveryActions(orgId: string, projectId: string) {
  await config(orgId, projectId);
  const result = await pool.query<Action>("SELECT * FROM delivery_actions WHERE org_id = $1 AND project_id = $2 ORDER BY created_at DESC LIMIT 100", [
    orgId,
    projectId,
  ]);
  return result.rows.map(out);
}

export async function requestDeliveryAction(user: AuthenticatedUser, projectId: string, input: DeliveryInput, fetchImpl?: FetchLike) {
  await access(user, projectId);
  const validated = deliveryInputSchema.parse(input);
  const parsed = { ...validated, commit_sha: validated.commit_sha.toLowerCase() };
  const saved = await config(user.org_id, projectId);
  if (!saved.delivery_config) throw new AppError(412, "Configure a delivery workflow first");
  if (!saved.delivery_config.environments.includes(parsed.environment)) throw new AppError(400, "Environment is not allowed by the delivery configuration");
  const { project, scm, actions } = await client(projectId, fetchImpl);
  const workflow = await actions.workflow(saved.delivery_config.workflow);
  const workflowSha = await scm.getBranchSha(project.default_branch);
  if (!workflowSha) throw new AppError(409, "The workflow's base branch no longer exists");
  await actions.assertReachableCommit(parsed.commit_sha, project.default_branch);
  const result = await inTransaction(async (db) => {
    const locked = await db.query<ConfigRow>("SELECT delivery_config, delivery_revision FROM projects WHERE id = $1 FOR UPDATE", [projectId]);
    if (locked.rows[0].delivery_revision !== saved.delivery_revision) throw new AppError(409, "Delivery configuration changed; review and request again");
    const inserted = await db.query<Action>(
      `INSERT INTO delivery_actions (org_id, project_id, operation, environment, version, commit_sha, config_revision,
       repository_url, workflow_id, workflow_ref, workflow_sha, requested_by_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
      [
        user.org_id,
        projectId,
        parsed.operation,
        parsed.environment,
        parsed.version,
        parsed.commit_sha,
        saved.delivery_revision,
        actions.repositoryUrl,
        String(workflow.id),
        project.default_branch,
        workflowSha,
        user.id,
      ],
    );
    await audit(user.org_id, user.email, "delivery.request", { project_id: projectId, action_id: inserted.rows[0].id, ...parsed }, db);
    return inserted.rows[0];
  });
  return out(result);
}

export async function approveDeliveryAction(user: AuthenticatedUser, projectId: string, actionId: string, approved: boolean, fetchImpl?: FetchLike) {
  if (!approved) throw new AppError(400, "Explicit approval is required to dispatch a delivery workflow");
  await access(user, projectId, true);
  const row = await action(user.org_id, projectId, actionId);
  if (row.status !== "pending") throw new AppError(409, "This request was already approved or cancelled; it will not be dispatched again");
  const saved = await config(user.org_id, projectId);
  const { project, scm, actions } = await client(projectId, fetchImpl);
  if (
    saved.delivery_revision !== row.config_revision ||
    project.default_branch !== row.workflow_ref ||
    actions.repositoryUrl !== row.repository_url ||
    (await scm.getBranchSha(row.workflow_ref)) !== row.workflow_sha
  ) {
    throw new AppError(409, "Delivery configuration or workflow branch changed; create a new request for approval");
  }
  await actions.workflow(row.workflow_id);
  await actions.assertReachableCommit(row.commit_sha, project.default_branch);
  await inTransaction(async (db) => {
    const locked = await db.query<{ delivery_revision: number; default_branch: string }>(
      "SELECT delivery_revision, default_branch FROM projects WHERE id = $1 FOR UPDATE",
      [projectId],
    );
    if (locked.rows[0].delivery_revision !== row.config_revision || locked.rows[0].default_branch !== row.workflow_ref) {
      throw new AppError(409, "Delivery configuration changed during approval; create a new request");
    }
    const active = await db.query(
      "SELECT id FROM delivery_actions WHERE project_id = $1 AND environment = $2 AND status IN ('dispatching','queued','in_progress','unknown') LIMIT 1",
      [projectId, row.environment],
    );
    if (active.rowCount) throw new AppError(409, "An active or uncertain delivery exists for this environment; refresh/reconcile it first");
    const updated = await db.query(
      "UPDATE delivery_actions SET status = 'dispatching', approved_by_id = $2, updated_at = now() WHERE id = $1 AND status = 'pending'",
      [row.id, user.id],
    );
    if (!updated.rowCount) throw new AppError(409, "This request was already approved or cancelled");
    await audit(user.org_id, user.email, "delivery.approve", { project_id: projectId, action_id: row.id }, db);
  });
  let runId: string;
  try {
    runId = await actions.dispatch(row.workflow_id, row.workflow_ref, {
      sdlc_action_id: row.id,
      sdlc_operation: row.operation,
      sdlc_environment: row.environment,
      sdlc_commit_sha: row.commit_sha,
      sdlc_version: row.version,
      sdlc_workflow_sha: row.workflow_sha,
    });
  } catch (error) {
    const rejected = error instanceof AppError && [401, 403, 404, 409].includes(error.statusCode);
    await pool.query(
      "UPDATE delivery_actions SET status = $3, conclusion = $4, error = $2, updated_at = now() WHERE id = $1 AND status = 'dispatching' AND provider_run_id IS NULL",
      [
        row.id,
        error instanceof Error ? error.message.slice(0, 2000) : "Dispatch outcome is unknown",
        rejected ? "cancelled" : "unknown",
        rejected ? "dispatch_rejected" : null,
      ],
    );
    await audit(user.org_id, user.email, rejected ? "delivery.dispatch_rejected" : "delivery.dispatch_uncertain", { project_id: projectId, action_id: row.id });
    throw error;
  }
  await pool.query(
    "UPDATE delivery_actions SET status = 'queued', provider_run_id = $2, provider_url = $3, updated_at = now() WHERE id = $1 AND status = 'dispatching' AND provider_run_id IS NULL",
    [row.id, runId, `${row.repository_url}/actions/runs/${runId}`],
  );
  await audit(user.org_id, user.email, "delivery.dispatched", { project_id: projectId, action_id: row.id, provider_run_id: runId });
  return out(await action(user.org_id, projectId, row.id));
}

export async function refreshDeliveryAction(user: AuthenticatedUser, projectId: string, actionId: string, fetchImpl?: FetchLike) {
  await access(user, projectId);
  const row = await action(user.org_id, projectId, actionId);
  if (row.status === "pending" || row.status === "cancelled" || row.status === "completed") return out(row);
  const { actions } = await client(projectId, fetchImpl);
  if (actions.repositoryUrl !== row.repository_url) throw new AppError(409, "The repository changed; reconcile the run in its original repository");
  const runId = row.provider_run_id ?? (await actions.findRun(row.workflow_id, row.workflow_ref, row.id));
  if (!runId) throw new AppError(409, "No correlated run was found in the latest 100 results. Do not redispatch; reconcile this request in GitHub Actions");
  const run = await actions.run(runId);
  if (
    String(run.id) !== runId ||
    String(run.workflow_id) !== row.workflow_id ||
    run.event !== "workflow_dispatch" ||
    run.display_title !== `SDLC ${row.id}` ||
    run.head_sha !== row.workflow_sha
  ) {
    throw new AppError(409, "Workflow identity does not match the approved request; inspect the run in GitHub Actions");
  }
  if (run.status === "completed" && run.conclusion === null) throw new AppError(502, "Completed workflow has no reported conclusion; refresh again later");
  const status = run.status === "completed" ? "completed" : run.status === "in_progress" ? "in_progress" : "queued";
  await inTransaction(async (db) => {
    const updated = await db.query(
      `UPDATE delivery_actions SET status = $2, provider_run_id = $3, provider_url = $4, conclusion = $5, error = NULL, updated_at = now(),
       completed_at = CASE WHEN $2 = 'completed' THEN COALESCE(completed_at, now()) ELSE completed_at END
       WHERE id = $1 AND status NOT IN ('completed','cancelled') AND NOT (status = 'in_progress' AND $2 = 'queued') RETURNING id`,
      [row.id, status, runId, `${row.repository_url}/actions/runs/${runId}`, run.conclusion],
    );
    if (updated.rowCount)
      await audit(user.org_id, user.email, "delivery.refresh", { project_id: projectId, action_id: row.id, status, conclusion: run.conclusion }, db);
  });
  return out(await action(user.org_id, projectId, row.id));
}

export async function cancelDeliveryRequest(user: AuthenticatedUser, projectId: string, actionId: string) {
  await access(user, projectId, true);
  const updated = await pool.query<Action>(
    "UPDATE delivery_actions SET status = 'cancelled', updated_at = now() WHERE id = $1 AND project_id = $2 AND org_id = $3 AND status = 'pending' RETURNING *",
    [actionId, projectId, user.org_id],
  );
  if (!updated.rows[0]) throw new AppError(409, "Only pending requests can be cancelled here; dispatched workflows must be managed in GitHub Actions");
  await audit(user.org_id, user.email, "delivery.cancel", { project_id: projectId, action_id: actionId });
  return out(updated.rows[0]);
}
