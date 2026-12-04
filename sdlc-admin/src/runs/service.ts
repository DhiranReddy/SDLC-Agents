import { audit } from "../audit.js";
import { settings } from "../config.js";
import { inTransaction, pool, type Queryable } from "../db.js";
import { randomUUID } from "node:crypto";
import { AppError, conflict, forbidden, notFound } from "../errors.js";
import { enqueueJob } from "../jobs/queue.js";
import { hasRole, pullRequestRoles, pushRoles, type AuthenticatedUser } from "../models.js";
import { notifyRun } from "../notifications/service.js";
import { observeRunStarted } from "../observability/runs.js";
import { assertProjectRole, defaultPolicy, loadProject, repositoryRef, scmClientFor } from "../projects.js";
import { pullRequestCreateUrl } from "../scm/repository-url.js";
import {
  createUserRequestDetails,
  ticketFingerprint,
  TicketSnapshotChangedError,
  userRequestKinds,
  type TicketDetails,
  type UserRequest,
  type WorkItemDetails,
} from "../tickets/common.js";
import { fetchTicket } from "../tickets/service.js";
import { assertWithinBudget } from "../usage/service.js";
import { activeStatuses, emitRunEvent, postAssistantMessage, setRunStatus, type RunStatus } from "./events.js";
import type { SubmittedFix } from "../agent/servers/fix.js";
import { captureReviewDiff, requirementsEvidence, type ReviewDiff } from "./review.js";
import { activeRunMember, assertCurrentApproval, recordTeamReview } from "./team-review.js";

export interface ReviewTarget {
  source_run_id: string;
  branch: string;
  head_sha: string;
  pr_number: number;
  pr_url: string;
}

interface StartFixBase {
  project_id: string;
  expected_ticket_fingerprint?: string;
  automation_claim?: { proposal_id: string; claim_id: string; content_hash: string };
  incident_claim?: { proposal_id: string; claim_token: string };
  model?: string;
  chat_session_id?: string | null;
  instructions?: string | null;
  review_target?: ReviewTarget;
  revision_claim?: { run_id: string; revision: string; review_id: string };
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
  if (input.expected_ticket_fingerprint && (
    workItem.details.provider === "user_request" ||
    ticketFingerprint(workItem.details as TicketDetails) !== input.expected_ticket_fingerprint
  )) {
    throw new TicketSnapshotChangedError(workItem.details as TicketDetails);
  }
  const workLabel = workItem.details.provider === "user_request"
    ? `Request "${workItem.details.title}"`
    : `ticket ${workItem.details.ticket_id}`;

  const runId = await inTransaction(async (client) => {
    // Serialises starts per project so two concurrent requests cannot both pass the active-run check.
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`run-start:${project.id}`]);
    await assertNoActiveRun(project.id, client);
    if (input.revision_claim) {
      const currentMember = await activeRunMember(user, client);
      const claimed = await client.query<{ requested_by_id: string | null; status: string; revision: string | null; review_id: string | null; decision: string | null }>(
        `SELECT r.requested_by_id, r.status, run_review_revision(r) AS revision,
          (SELECT rr.id::text FROM run_reviews rr WHERE rr.run_id = r.id AND rr.revision = run_review_revision(r) ORDER BY rr.id DESC LIMIT 1) AS review_id,
          (SELECT rr.decision FROM run_reviews rr WHERE rr.run_id = r.id AND rr.revision = run_review_revision(r) ORDER BY rr.id DESC LIMIT 1) AS decision
         FROM agent_runs r WHERE r.id = $1 AND r.org_id = $2 AND r.project_id = $3 FOR UPDATE`,
        [input.revision_claim.run_id, user.org_id, project.id],
      );
      const row = claimed.rows[0];
      if (!row || !["prepared", "ready_for_test"].includes(row.status) || row.revision !== input.revision_claim.revision
        || row.review_id !== input.revision_claim.review_id || row.decision !== "changes_requested") {
        throw conflict("The review changed; refresh before revising this run");
      }
      if (row.requested_by_id !== user.id && !hasRole(currentMember.role, pushRoles)) throw forbidden("Only the requester or a team developer can revise this run");
    }
    if (input.automation_claim) {
      if (input.expected_ticket_fingerprint !== input.automation_claim.content_hash) {
        throw conflict("The approval claim does not match the reviewed ticket snapshot");
      }
      const currentClaim = await client.query(
        `SELECT id FROM ticket_automation_proposals
         WHERE id = $1 AND org_id = $2 AND project_id = $3 AND approved_by_id = $4
           AND status = 'approving' AND approval_claim_id = $5 AND content_hash = $6
         FOR UPDATE`,
        [
          input.automation_claim.proposal_id,
          user.org_id,
          project.id,
          user.id,
          input.automation_claim.claim_id,
          input.automation_claim.content_hash,
        ],
      );
      if (!currentClaim.rowCount) throw conflict("This approval claim is no longer active; refresh and review the proposal again");
    }
    if (input.incident_claim) {
      if (!input.user_request) throw conflict("Incident approval requires a direct user request");
      const current = await client.query<{ policy: Parameters<typeof defaultPolicy>[0]; role: AuthenticatedUser["role"] }>(
        `SELECT p.policy, m.role FROM monitoring_proposals mp
         JOIN projects p ON p.id = mp.project_id AND p.org_id = mp.org_id
         JOIN monitoring_config c ON c.project_id = p.id AND c.org_id = p.org_id AND c.enabled
         JOIN users u ON u.id = $4 AND u.is_active
         JOIN team_memberships m ON m.user_id = u.id AND m.org_id = mp.org_id AND m.is_active
         JOIN auth_sessions s ON s.id = $6 AND s.user_id = u.id AND s.revoked_at IS NULL AND s.expires_at > now()
         WHERE mp.id = $1 AND mp.org_id = $2 AND mp.project_id = $3 AND mp.approved_by_id = $4
           AND mp.status = 'approving' AND mp.approval_claim_id = $5
         FOR UPDATE OF mp, p, c, u, m, s`,
        [input.incident_claim.proposal_id, user.org_id, project.id, user.id, input.incident_claim.claim_token, user.session_id],
      );
      if (!current.rows[0]) throw conflict("This incident approval claim is no longer active");
      if (!hasRole(current.rows[0].role, defaultPolicy(current.rows[0].policy).start_roles)) {
        throw forbidden("Your current role is not allowed to start runs for this project");
      }
    }
    const run = await client.query<{ id: string }>(
      `INSERT INTO agent_runs (org_id, project_id, ticket_id, chat_session_id, requested_by_id, ticket_snapshot, instructions, base_branch, model_id, review_target)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [user.org_id, project.id, workItem.id, input.chat_session_id ?? null, user.id, JSON.stringify(workItem.details),
        input.instructions?.trim() || null, project.default_branch, input.model ?? settings.AGENT_FIX_MODEL ?? settings.AGENT_CHAT_MODEL ?? settings.ANTHROPIC_MODEL,
        input.review_target ? JSON.stringify(input.review_target) : null],
    );
    const id = run.rows[0].id;
    const jobId = await enqueueJob("fix_run", { run_id: id }, {}, client);
    if (settings.GITHUB_ACTIONS_WORKER_ENABLED) {
      await enqueueJob("github_actions_dispatch", { job_id: jobId }, {}, client);
    }
    await emitRunEvent(id, "queued", `${workLabel} queued on ${project.name} (base branch ${project.default_branch}).`, {}, client);
    await audit(user.org_id, user.email, "run.start", {
      run_id: id,
      project_id: project.id,
      ...(workItem.details.provider === "user_request"
        ? { request: workItem.details.ticket_id }
        : { ticket: workItem.details.ticket_id }),
    }, client);
    await notifyRun(id, "fix_started", {}, client);
    if (input.automation_claim) {
      const started = await client.query(
        `UPDATE ticket_automation_proposals
         SET status = 'started', run_id = $2, approval_claim_id = NULL
         WHERE id = $1 AND org_id = $3 AND project_id = $4 AND approved_by_id = $5
           AND status = 'approving' AND approval_claim_id = $6 AND content_hash = $7`,
        [
          input.automation_claim.proposal_id,
          id,
          user.org_id,
          project.id,
          user.id,
          input.automation_claim.claim_id,
          input.automation_claim.content_hash,
        ],
      );
      if (!started.rowCount) throw conflict("This approval claim changed before the run could be committed");
      await audit(user.org_id, user.email, "ticket_automation.proposal_started", {
        proposal_id: input.automation_claim.proposal_id,
        project_id: project.id,
        ticket_id: workItem.details.ticket_id,
        run_id: id,
      }, client);
    }
    if (input.incident_claim) {
      const started = await client.query(
        `UPDATE monitoring_proposals SET status = 'started', run_id = $2, approval_claim_id = NULL
         WHERE id = $1 AND org_id = $3 AND project_id = $4 AND approved_by_id = $5
           AND status = 'approving' AND approval_claim_id = $6`,
        [input.incident_claim.proposal_id, id, user.org_id, project.id, user.id, input.incident_claim.claim_token],
      );
      if (!started.rowCount) throw conflict("The incident claim changed before the run could be committed");
      await audit(user.org_id, user.email, "monitoring.proposal_started", {
        proposal_id: input.incident_claim.proposal_id, project_id: project.id, run_id: id,
      }, client);
    }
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
  prr.email AS pr_raised_by_email, prc.email AS pr_closed_by_email, (r.fix_patch IS NOT NULL) AS has_saved_fix, r.submitted_fix,
  run_review_revision(r) AS review_revision,
  CASE WHEN o.personal_owner_id IS NOT NULL OR r.status NOT IN ('prepared', 'ready_for_test') OR run_review_revision(r) IS NULL THEN NULL
    ELSE COALESCE((SELECT rr.decision FROM run_reviews rr WHERE rr.run_id = r.id AND rr.revision = run_review_revision(r) ORDER BY rr.id DESC LIMIT 1), 'pending') END AS review_status`;
const runFrom = `agent_runs r JOIN projects p ON p.id = r.project_id
  JOIN orgs o ON o.id = r.org_id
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
  submitted_fix: SubmittedFix | null;
  review_revision: string | null;
  review_status: "pending" | "approved" | "changes_requested" | null;
}

function runOut(row: RunDbRow) {
  const { ticket_snapshot: ticket, submitted_fix, input_tokens, output_tokens, requested_by_email, requested_by_name, ...rest } = row;
  const isUserRequest = ticket.provider === "user_request";
  const request = ticket.provider === "user_request"
    ? { kind: userRequestKinds.find((kind) => kind === ticket.type) ?? "task", description: ticket.description ?? ticket.title }
    : null;
  return {
    ...rest,
    requirements_evidence: requirementsEvidence(ticket.acceptance_criteria, submitted_fix, row.changed_files, row.check_results),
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

export async function getRunDiff(orgId: string, runId: string): Promise<{ available: boolean; diff: ReviewDiff | null }> {
  const result = await pool.query<{ review_diff: ReviewDiff | null; fix_patch: string | null }>(
    "SELECT review_diff, fix_patch FROM agent_runs WHERE id = $1 AND org_id = $2", [runId, orgId],
  );
  const row = result.rows[0];
  if (!row) throw notFound("Run not found");
  const diff = row.fix_patch ? captureReviewDiff(row.fix_patch) : row.review_diff;
  return { available: diff !== null, diff };
}

export async function retryRun(
  user: AuthenticatedUser,
  runId: string,
  input: { approved: boolean; instructions?: string },
  chatSessionId?: string | null,
) {
  if (!input.approved) throw new AppError(400, "Explicit approval is required before retrying a run");
  if (input.instructions !== undefined && input.instructions.length > 8000) throw new AppError(400, "Guidance must not exceed 8000 characters");
  const run = await getRun(user.org_id, runId);
  let revisionClaim: StartFixBase["revision_claim"];
  let retryInstructions = input.instructions ?? run.instructions;
  if (["prepared", "ready_for_test"].includes(run.status)) {
    const member = await activeRunMember(user);
    if (member.personal || (run.requested_by_id !== user.id && !hasRole(member.role, pushRoles))) {
      throw forbidden("Only the requester or a team developer can revise this run");
    }
    const feedback = await pool.query<{ id: string; revision: string; decision: string; comment: string | null }>(
      `SELECT rr.id::text, rr.revision, rr.decision, rr.comment FROM agent_runs r
       JOIN LATERAL (SELECT * FROM run_reviews WHERE run_id = r.id AND revision = run_review_revision(r) ORDER BY id DESC LIMIT 1) rr ON true
       WHERE r.id = $1 AND r.org_id = $2`,
      [runId, user.org_id],
    );
    const review = feedback.rows[0];
    if (!review || review.decision !== "changes_requested" || !review.comment) throw conflict("Only a current changes-requested review can be revised");
    revisionClaim = { run_id: runId, revision: review.revision, review_id: review.id };
    retryInstructions = [
      `Reviewer requested these changes to the earlier run:\n${review.comment}`,
      ...(run.instructions ? [`Original requester guidance:\n${run.instructions.slice(0, 1800)}`] : []),
      ...(input.instructions?.trim() ? [`Additional revision guidance:\n${input.instructions.trim().slice(0, 1800)}`] : []),
    ].join("\n\n").slice(0, 8000);
  } else if (!["failed", "cancelled", "needs_input"].includes(run.status)) {
    throw conflict("Only failed, cancelled, awaiting-input or changes-requested runs can be retried");
  }
  if (run.status === "needs_input" && !input.instructions?.trim()) {
    throw new AppError(400, "Provide an answer to the clarification question before retrying");
  }
  const common = {
    project_id: run.project_id,
    model: run.model_id ?? undefined,
    instructions: retryInstructions,
    chat_session_id: chatSessionId,
    revision_claim: revisionClaim,
  };
  const result = run.ticket.source === "user_request" && run.ticket.request
    ? await startFix(user, {
        ...common,
        user_request: {
          title: run.ticket.title,
          description: run.ticket.request.description,
          kind: run.ticket.request.kind,
          acceptance_criteria: run.ticket.acceptance_criteria?.split(/\r?\n/).filter((line) => line.trim()),
        },
      })
    : await startFix(user, { ...common, ticket_id: run.ticket.id });
  await audit(user.org_id, user.email, "run.retry", { source_run_id: runId, run_id: result.run_id, project_id: run.project_id });
  return { ...result, source_run_id: runId };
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
  const result = await pool.query<{ id: string; run_id: string; step: string; level: string; message: string; data: unknown; created_at: Date }>(
    "SELECT id, run_id, step, level, message, data, created_at FROM run_events WHERE run_id = $1 AND id > $2 ORDER BY id LIMIT 500",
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
 * Pushes a saved, checked fix on a fresh clone without running the AI again. Shared-team fixes require
 * revision-specific approval; only solution developers and super admins may push.
 */
export async function pushPreparedRun(user: AuthenticatedUser, runId: string, approval?: { approved: boolean; revision: string }) {
  if (approval && !approval.approved) throw new AppError(400, "Explicit approval is required before reviewing and pushing a run");
  const member = await activeRunMember(user);
  if (!hasRole(member.role, pushRoles)) throw forbidden("Only a Solution developer or Super admin can push a prepared fix");
  const run = await getRun(user.org_id, runId);
  await assertProjectRole({ ...user, role: member.role }, run.project_id, "push");
  if (run.status !== "prepared") throw conflict(`Only a prepared fix can be pushed (this run is ${run.status})`);
  if (!run.has_saved_fix) throw conflict("The prepared fix was not saved; start the fix again");
  await inTransaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`run-start:${run.project_id}`]);
    await assertNoActiveRun(run.project_id, client);
    const currentMember = await activeRunMember(user, client);
    if (!hasRole(currentMember.role, pushRoles)) throw forbidden("You no longer have permission to push this fix");
    await assertProjectRole({ ...user, role: currentMember.role }, run.project_id, "push", client);
    const current = await client.query<{ revision: string | null; has_submission: boolean }>(
      "SELECT run_review_revision(r) AS revision, submitted_fix IS NOT NULL AS has_submission FROM agent_runs r WHERE id = $1 AND org_id = $2 AND status = 'prepared' FOR UPDATE",
      [runId, user.org_id],
    );
    if (!current.rows[0]) throw conflict("The prepared fix is no longer available");
    if (!currentMember.personal && !current.rows[0].has_submission) throw conflict("The prepared fix is incomplete; start a new run");
    if (approval) {
      if (current.rows[0].revision !== approval.revision) throw conflict("The run changed; refresh and review the current revision");
      await recordTeamReview(client, user, runId, { revision: approval.revision, decision: "approved" });
    }
    if (!currentMember.personal) await assertCurrentApproval(client, runId, current.rows[0].revision);
    const updated = await client.query(
      "UPDATE agent_runs SET status = 'queued', push_requested_by_id = $2, push_approved_revision = $3, finished_at = NULL, error = NULL WHERE id = $1 AND status = 'prepared' AND fix_patch IS NOT NULL",
      [runId, user.id, currentMember.personal ? null : current.rows[0].revision],
    );
    if (!updated.rowCount) throw conflict("The prepared fix is no longer available; refresh to see its current status");
    const jobId = await enqueueJob("fix_run", { run_id: runId }, {}, client);
    if (settings.GITHUB_ACTIONS_WORKER_ENABLED) {
      await enqueueJob("github_actions_dispatch", { job_id: jobId }, {}, client);
    }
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

export async function getPullRequestApproval(orgId: string, runId: string) {
  const run = await getRun(orgId, runId);
  if (run.status !== "ready_for_test" || !run.branch) throw conflict(`A pull request can only be raised for a fix that is ready for test (this run is ${run.status})`);
  const { repository } = await loadProject(run.project_id);
  return {
    run_id: run.id,
    branch: run.branch,
    base_branch: run.base_branch,
    manual_url: pullRequestCreateUrl(repositoryRef(repository), run.base_branch, run.branch),
    ...(run.review_revision ? { revision: run.review_revision } : {}),
  };
}

/** Raises the pull request from the fix branch to the base branch once the developer has tested it. Super admins only. */
export async function raisePullRequest(user: AuthenticatedUser, runId: string, approval?: { approved: boolean; revision: string; branch: string }) {
  if (approval && !approval.approved) throw new AppError(400, "Explicit approval is required before creating a pull request");
  const member = await activeRunMember(user);
  if (!hasRole(member.role, pullRequestRoles)) throw forbidden("Only a Super admin can raise pull requests");
  const run = await getRun(user.org_id, runId);
  await assertProjectRole({ ...user, role: member.role }, run.project_id, "pull_request");
  if (run.status === "pr_raised" && run.pr_url) return { pr_url: run.pr_url, pr_number: run.pr_number, already_raised: true };
  if (run.status !== "ready_for_test" || !run.branch) throw conflict(`A pull request can only be raised for a fix that is ready for test (this run is ${run.status})`);
  const { repository } = await loadProject(run.project_id);
  const ticketRow = await pool.query<{ ticket_snapshot: WorkItemDetails }>("SELECT ticket_snapshot FROM agent_runs WHERE id = $1", [runId]);
  const ticket = ticketRow.rows[0].ticket_snapshot;
  const { client } = await scmClientFor(repository);
  const changeType = ticket.provider === "user_request" && ticket.type !== "bug" ? "feat" : "fix";
  const pull = await inTransaction(async (db) => {
    const currentMember = await activeRunMember(user, db);
    if (!hasRole(currentMember.role, pullRequestRoles)) throw forbidden("You no longer have permission to raise pull requests");
    await assertProjectRole({ ...user, role: currentMember.role }, run.project_id, "pull_request", db);
    const current = await db.query<{ revision: string | null; status: string; branch: string | null; commit_sha: string | null }>(
      "SELECT run_review_revision(r) AS revision, status, branch, commit_sha FROM agent_runs r WHERE id = $1 AND org_id = $2 FOR UPDATE",
      [runId, user.org_id],
    );
    const row = current.rows[0];
    if (!row || row.status !== "ready_for_test" || row.branch !== run.branch || row.commit_sha !== run.commit_sha ||
      row.revision !== run.review_revision) throw conflict("Run changed; refresh and review it again");
    if (approval && (row.revision !== approval.revision || row.branch !== approval.branch)) {
      throw conflict("Run changed; refresh and review it again");
    }
    if (!currentMember.personal) {
      if (approval) await recordTeamReview(db, user, runId, { revision: approval.revision, decision: "approved" });
      await assertCurrentApproval(db, runId, row.revision);
      if (!row.commit_sha || await client.getBranchSha(run.branch!) !== row.commit_sha) throw conflict("The remote branch changed; review a new run before raising a pull request");
    }
    const created = await client.createPullRequest({
      title: `${changeType}(${ticket.ticket_id}): ${ticket.title}`.slice(0, 250),
      head: run.branch!,
      base: run.base_branch,
      body: pullRequestBody(run, ticket),
    });
    await setRunStatus(runId, "pr_raised", { pr_url: created.url, pr_number: created.number, pr_raised_by_id: user.id }, db);
    await emitRunEvent(runId, "pull_request", `Pull request raised: ${created.url}`, {}, db);
    await audit(user.org_id, user.email, "run.pull_request", { run_id: runId, pr_url: created.url }, db);
    await notifyRun(runId, "pr_raised", {}, db);
    return created;
  });
  const workLabel = ticket.provider === "user_request" ? ticket.title : ticket.ticket_id;
  await postAssistantMessage(run.chat_session_id, `Pull request raised for ${workLabel}: ${pull.url}\nIt merges \`${run.branch}\` into \`${run.base_branch}\`; your team's review and CI apply as usual.`, runId);
  return { pr_url: pull.url, pr_number: pull.number, already_raised: false };
}

/**
 * Closes (GitHub) / abandons (Azure DevOps) a pull request SDLC Agent raised for this team, without merging.
 * Only pull requests recorded on a run can be closed here, never ones raised manually. Super admins only.
 */
export async function closePullRequest(user: AuthenticatedUser, runId: string) {
  const member = await activeRunMember(user);
  if (!hasRole(member.role, pullRequestRoles)) throw forbidden("Only a Super admin can close pull requests");
  const run = await getRun(user.org_id, runId);
  await assertProjectRole({ ...user, role: member.role }, run.project_id, "pull_request");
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
