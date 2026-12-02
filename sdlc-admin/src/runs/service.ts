import { audit } from "../audit.js";
import { settings } from "../config.js";
import { inTransaction, pool, type Queryable } from "../db.js";
import { randomUUID } from "node:crypto";
import { AppError, conflict, forbidden, notFound } from "../errors.js";
import { enqueueJob } from "../jobs/queue.js";
import { hasRole, pullRequestRoles, pushRoles, type AuthenticatedUser } from "../models.js";
import { notifyRun } from "../notifications/service.js";
import { observeRunStarted } from "../observability/runs.js";
import { assertProjectRole, loadProject, scmClientFor } from "../projects.js";
import { createUserRequestDetails, userRequestKinds, type UserRequest, type WorkItemDetails } from "../tickets/common.js";
import { fetchTicket } from "../tickets/service.js";
import { assertWithinBudget } from "../usage/service.js";
import { activeStatuses, emitRunEvent, postAssistantMessage, setRunStatus, type RunStatus } from "./events.js";

export interface ReviewTarget {
  source_run_id: string;
  branch: string;
  head_sha: string;
  pr_number: number;
  pr_url: string;
}

interface StartFixBase {
  project_id: string;
  model?: string;
  chat_session_id?: string | null;
  instructions?: string | null;
  review_target?: ReviewTarget;
}

export type StartFixInput = StartFixBase & (
  | { ticket_id: string; user_request?: never }
  | { ticket_id?: never; user_request: UserRequest }
);

/** One active (queued or running) fix run per project; the 409 names the run to wait for or cancel. */
export async function assertNoActiveRun(projectId: string, db: Queryable = pool): Promise<void> {
  const active = await db.query<{ id: string; status: RunStatus; ticket: string | null; project_name: string }>(
    `SELECT r.id, r.status, r.ticket_snapshot->>'ticket_id' AS ticket, p.name AS project_name
     FROM agent_runs r JOIN projects p ON p.id = r.project_id
     WHERE r.project_id = $1 AND r.status = ANY($2) ORDER BY r.created_at LIMIT 1`,
    [projectId, activeStatuses],
  );
  const run = active.rows[0];
  if (run) {
    throw conflict(`${run.project_name} already has an active fix run${run.ticket ? ` for ${run.ticket}` : ""} (run ${run.id}, ${run.status}). `
      + "Wait for it to finish or cancel it before starting another.");
  }
}

export async function startFix(user: AuthenticatedUser, input: StartFixInput) {
  await assertWithinBudget(user.org_id);
  await assertProjectRole(user, input.project_id, "start");
  const today = await pool.query<{ count: string }>(
    "SELECT count(*)::text AS count FROM agent_runs WHERE requested_by_id = $1 AND created_at > now() - interval '1 day'",
    [user.id],
  );
  if (Number(today.rows[0].count) >= settings.RUN_MAX_PER_USER_PER_DAY) {
    throw new AppError(429, `Daily limit of ${settings.RUN_MAX_PER_USER_PER_DAY} fix runs reached; try again tomorrow`);
  }
  await assertNoActiveRun(input.project_id);
  const { project } = await loadProject(input.project_id);
  const workItem = input.user_request
    ? {
        id: null,
        details: createUserRequestDetails(input.user_request, `TASK-${randomUUID().slice(0, 8).toUpperCase()}`),
      }
    : await fetchTicket(user, input.ticket_id, input.project_id);
  const workLabel = workItem.details.provider === "user_request"
    ? `Request "${workItem.details.title}"`
    : `ticket ${workItem.details.ticket_id}`;

  const runId = await inTransaction(async (client) => {
    // Serialises starts per project so two concurrent requests cannot both pass the active-run check.
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`run-start:${project.id}`]);
    await assertNoActiveRun(project.id, client);
    const run = await client.query<{ id: string }>(
      `INSERT INTO agent_runs (org_id, project_id, ticket_id, chat_session_id, requested_by_id, ticket_snapshot, instructions, base_branch, model_id, review_target)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [user.org_id, project.id, workItem.id, input.chat_session_id ?? null, user.id, JSON.stringify(workItem.details),
        input.instructions?.trim() || null, project.default_branch, input.model ?? settings.AGENT_FIX_MODEL ?? settings.AGENT_CHAT_MODEL ?? settings.ANTHROPIC_MODEL,
        input.review_target ? JSON.stringify(input.review_target) : null],
    );
    const id = run.rows[0].id;
    await enqueueJob("fix_run", { run_id: id }, {}, client);
    await emitRunEvent(id, "queued", `${workLabel} queued on ${project.name} (base branch ${project.default_branch}).`, {}, client);
    await audit(user.org_id, user.email, "run.start", {
      run_id: id,
      project_id: project.id,
      ...(workItem.details.provider === "user_request"
        ? { request: workItem.details.ticket_id }
        : { ticket: workItem.details.ticket_id }),
    }, client);
    await notifyRun(id, "fix_started", {}, client);
    return id;
  });
  observeRunStarted();
  return {
    run_id: runId,
    project: project.name,
    ticket_id: workItem.details.ticket_id,
    ticket_title: workItem.details.title,
    base_branch: project.default_branch,
  };
}

const runColumns = `r.id, r.project_id, p.name AS project_name, r.status, r.ticket_snapshot, r.instructions, r.model_id, r.base_branch, r.branch,
  r.commit_sha, r.attempts, r.summary, r.root_cause, r.test_instructions, r.changed_files, r.check_results, r.pr_url, r.pr_number,
  r.error, r.input_tokens, r.output_tokens, r.chat_session_id, r.created_at, r.started_at, r.finished_at,
  r.requested_by_id, ru.email AS requested_by_email, ru.name AS requested_by_name, pu.email AS pushed_by_email,
  prr.email AS pr_raised_by_email, prc.email AS pr_closed_by_email, (r.fix_patch IS NOT NULL) AS has_saved_fix`;
const runFrom = `agent_runs r JOIN projects p ON p.id = r.project_id
  LEFT JOIN users ru ON ru.id = r.requested_by_id LEFT JOIN users pu ON pu.id = r.push_requested_by_id
  LEFT JOIN users prr ON prr.id = r.pr_raised_by_id LEFT JOIN users prc ON prc.id = r.pr_closed_by_id`;

interface RunDbRow {
  id: string;
  project_id: string;
  project_name: string;
  status: RunStatus;
  ticket_snapshot: WorkItemDetails;
  instructions: string | null;
  model_id: string | null;
  base_branch: string;
  branch: string | null;
  commit_sha: string | null;
  attempts: number;
  summary: string | null;
  root_cause: string | null;
  test_instructions: string | null;
  changed_files: Array<{ path: string; added: number; removed: number }>;
  check_results: Array<{ name: string; status: string; command: string | null; exit_code: number | null; duration_seconds: number; output: string }>;
  pr_url: string | null;
  pr_number: number | null;
  error: string | null;
  input_tokens: string;
  output_tokens: string;
  chat_session_id: string | null;
  created_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
  requested_by_id: string | null;
  requested_by_email: string | null;
  requested_by_name: string | null;
  pushed_by_email: string | null;
  pr_raised_by_email: string | null;
  pr_closed_by_email: string | null;
  has_saved_fix: boolean;
}

function runOut(row: RunDbRow) {
  const { ticket_snapshot: ticket, input_tokens, output_tokens, requested_by_email, requested_by_name, ...rest } = row;
  const isUserRequest = ticket.provider === "user_request";
  const request = ticket.provider === "user_request"
    ? { kind: userRequestKinds.find((kind) => kind === ticket.type) ?? "task", description: ticket.description ?? ticket.title }
    : null;
  return {
    ...rest,
    ticket: {
      id: ticket.ticket_id,
      title: ticket.title,
      url: ticket.url,
      status: ticket.status,
      acceptance_criteria: ticket.acceptance_criteria,
      source: isUserRequest ? "user_request" as const : "ticket" as const,
      request,
    },
    requested_by: requested_by_email ? { email: requested_by_email, name: requested_by_name } : null,
    usage: { input_tokens: Number(input_tokens), output_tokens: Number(output_tokens) },
    created_at: row.created_at.toISOString(),
    started_at: row.started_at?.toISOString() ?? null,
    finished_at: row.finished_at?.toISOString() ?? null,
  };
}

export type RunView = ReturnType<typeof runOut>;

export async function getRun(orgId: string, runId: string): Promise<RunView> {
  const result = await pool.query<RunDbRow>(`SELECT ${runColumns} FROM ${runFrom} WHERE r.id = $1 AND r.org_id = $2`, [runId, orgId]);
  if (!result.rows[0]) throw notFound("Run not found");
  return runOut(result.rows[0]);
}

export async function listRuns(orgId: string, filters: { project_id?: string; status?: RunStatus; chat_session_id?: string; requested_by_id?: string; limit?: number; offset?: number } = {}) {
  const conditions = ["r.org_id = $1"];
  const values: unknown[] = [orgId];
  for (const [column, value] of [["r.project_id", filters.project_id], ["r.status", filters.status], ["r.chat_session_id", filters.chat_session_id], ["r.requested_by_id", filters.requested_by_id]] as const) {
    if (value) {
      values.push(value);
      conditions.push(`${column} = $${values.length}`);
    }
  }
  values.push(Math.min(filters.limit ?? 50, 200), filters.offset ?? 0);
  const result = await pool.query<RunDbRow>(
    `SELECT ${runColumns} FROM ${runFrom} WHERE ${conditions.join(" AND ")}
     ORDER BY r.created_at DESC LIMIT $${values.length - 1} OFFSET $${values.length}`,
    values,
  );
  return result.rows.map(runOut);
}

export async function listRunEvents(orgId: string, runId: string, afterId = 0) {
  await getRun(orgId, runId);
  const result = await pool.query<{ id: string; step: string; level: string; message: string; data: unknown; created_at: Date }>(
    "SELECT id, step, level, message, data, created_at FROM run_events WHERE run_id = $1 AND id > $2 ORDER BY id LIMIT 500",
    [runId, afterId],
  );
  return result.rows.map((row) => ({ ...row, id: Number(row.id), created_at: row.created_at.toISOString() }));
}

export async function cancelRun(user: AuthenticatedUser, runId: string) {
  const run = await getRun(user.org_id, runId);
  if (!activeStatuses.includes(run.status)) throw conflict(`Run is already ${run.status}`);
  if (!hasRole(user.role, pushRoles) && run.requested_by_id !== user.id) throw forbidden("Contributors can only cancel their own fix runs");
  const cancelled = await setRunStatus(runId, "cancelled", { error: `Cancelled by ${user.email}` }, pool, { previousStatuses: activeStatuses });
  if (!cancelled) throw conflict("Run is no longer active; refresh to see its current status");
  await emitRunEvent(runId, "cancelled", `Cancelled by ${user.email}.`, { level: "warning" });
  await audit(user.org_id, user.email, "run.cancel", { run_id: runId });
  return getRun(user.org_id, runId);
}

/**
 * Pushes a fix a contributor prepared: the saved, checked change is re-applied to a fresh clone and pushed to a
 * feature branch without running the AI again. Solution developers and super admins only.
 */
export async function pushPreparedRun(user: AuthenticatedUser, runId: string) {
  if (!hasRole(user.role, pushRoles)) throw forbidden("Only a Solution developer or Super admin can push a prepared fix");
  const run = await getRun(user.org_id, runId);
  await assertProjectRole(user, run.project_id, "push");
  if (run.status !== "prepared") throw conflict(`Only a prepared fix can be pushed (this run is ${run.status})`);
  if (!run.has_saved_fix) throw conflict("The prepared fix was not saved; start the fix again");
  await inTransaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`run-start:${run.project_id}`]);
    await assertNoActiveRun(run.project_id, client);
    const updated = await client.query(
      "UPDATE agent_runs SET status = 'queued', push_requested_by_id = $2, finished_at = NULL, error = NULL WHERE id = $1 AND status = 'prepared' AND fix_patch IS NOT NULL",
      [runId, user.id],
    );
    if (!updated.rowCount) throw conflict("The prepared fix is no longer available; refresh to see its current status");
    await enqueueJob("fix_run", { run_id: runId }, {}, client);
    await emitRunEvent(runId, "queued", `${user.email} asked to push the prepared fix; re-applying it to a fresh clone.`, {}, client);
    await audit(user.org_id, user.email, "run.push_prepared", { run_id: runId, ticket: run.ticket.id, prepared_by: run.requested_by?.email ?? null }, client);
  });
  return getRun(user.org_id, runId);
}

function pullRequestBody(run: RunView, ticket: WorkItemDetails): string {
  const checks = run.check_results.map((check) => `- ${check.status === "passed" ? "✅" : check.status === "skipped" ? "⏭️" : "❌"} ${check.name}`).join("\n");
  const criteria = (ticket.acceptance_criteria ?? "").split("\n").map((line) => line.replace(/^[-*\d.)\s]+/, "").trim()).filter(Boolean);
  return [
    `## ${ticket.provider === "user_request" ? "User request" : ticket.ticket_id}: ${ticket.title}`,
    ticket.url ? `Ticket: ${ticket.url}` : "",
    "",
    "## Root cause",
    run.root_cause ?? "_Not recorded._",
    "",
    "## What changed",
    run.summary ?? "_Not recorded._",
    "",
    "## Acceptance criteria",
    ...(criteria.length ? criteria.map((item) => `- [ ] ${item}`) : ["_None provided on the ticket._"]),
    "",
    "## Checks",
    checks || "_No checks recorded._",
    "",
    "## How to test",
    run.test_instructions ?? "",
    "",
    "---",
    "AI-assisted change prepared by SDLC Agent and tested by a developer before this pull request was raised.",
  ].join("\n");
}

/** Raises the pull request from the fix branch to the base branch once the developer has tested it. Super admins only. */
export async function raisePullRequest(user: AuthenticatedUser, runId: string) {
  if (!hasRole(user.role, pullRequestRoles)) throw forbidden("Only a Super admin can raise pull requests");
  const run = await getRun(user.org_id, runId);
  await assertProjectRole(user, run.project_id, "pull_request");
  if (run.status === "pr_raised" && run.pr_url) return { pr_url: run.pr_url, pr_number: run.pr_number, already_raised: true };
  if (run.status !== "ready_for_test" || !run.branch) throw conflict(`A pull request can only be raised for a fix that is ready for test (this run is ${run.status})`);
  const { repository } = await loadProject(run.project_id);
  const ticketRow = await pool.query<{ ticket_snapshot: WorkItemDetails }>("SELECT ticket_snapshot FROM agent_runs WHERE id = $1", [runId]);
  const ticket = ticketRow.rows[0].ticket_snapshot;
  const { client } = await scmClientFor(repository);
  const changeType = ticket.provider === "user_request" && ticket.type !== "bug" ? "feat" : "fix";
  const pull = await client.createPullRequest({
    title: `${changeType}(${ticket.ticket_id}): ${ticket.title}`.slice(0, 250),
    head: run.branch,
    base: run.base_branch,
    body: pullRequestBody(run, ticket),
  });
  await setRunStatus(runId, "pr_raised", { pr_url: pull.url, pr_number: pull.number, pr_raised_by_id: user.id });
  await emitRunEvent(runId, "pull_request", `Pull request raised: ${pull.url}`);
  await audit(user.org_id, user.email, "run.pull_request", { run_id: runId, pr_url: pull.url });
  await notifyRun(runId, "pr_raised");
  const workLabel = ticket.provider === "user_request" ? ticket.title : ticket.ticket_id;
  await postAssistantMessage(run.chat_session_id, `Pull request raised for ${workLabel}: ${pull.url}\nIt merges \`${run.branch}\` into \`${run.base_branch}\`; your team's review and CI apply as usual.`, runId);
  return { pr_url: pull.url, pr_number: pull.number, already_raised: false };
}

/**
 * Closes (GitHub) / abandons (Azure DevOps) a pull request SDLC Agent raised for this team, without merging.
 * Only pull requests recorded on a run can be closed here, never ones raised manually. Super admins only.
 */
export async function closePullRequest(user: AuthenticatedUser, runId: string) {
  if (!hasRole(user.role, pullRequestRoles)) throw forbidden("Only a Super admin can close pull requests");
  const run = await getRun(user.org_id, runId);
  if (run.status !== "pr_raised" || !run.pr_number) {
    throw conflict(`Only an open pull request raised by SDLC Agent can be closed (this run is ${run.status})`);
  }
  const { repository } = await loadProject(run.project_id);
  const { client } = await scmClientFor(repository);
  await client.closePullRequest(run.pr_number);
  await setRunStatus(runId, "closed", { pr_closed_by_id: user.id });
  await emitRunEvent(runId, "pull_request", `Pull request closed without merging by ${user.email}: ${run.pr_url}`, { level: "warning" });
  await audit(user.org_id, user.email, "run.pull_request_close", { run_id: runId, pr_url: run.pr_url });
  await notifyRun(runId, "pr_closed");
  await postAssistantMessage(run.chat_session_id, `Pull request for ${run.ticket.id} was closed without merging by ${user.email}: ${run.pr_url}\nThe branch \`${run.branch}\` is kept.`, runId);
  return getRun(user.org_id, runId);
}
