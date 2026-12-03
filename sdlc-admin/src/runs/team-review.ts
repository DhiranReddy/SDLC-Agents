import { audit } from "../audit.js";
import { inTransaction, pool, type Queryable } from "../db.js";
import { conflict, forbidden, notFound } from "../errors.js";
import { hasRole, pushRoles, type AuthenticatedUser, type UserRole } from "../models.js";
import { notifyRun } from "../notifications/service.js";
import { isDeepStrictEqual } from "node:util";
import { captureReviewDiff } from "./review.js";

type Decision = "approved" | "changes_requested";
interface ReviewRow {
  id: string;
  revision: string;
  reviewer_user_id: string;
  decision: Decision;
  comment: string | null;
  created_at: Date;
}

export async function activeRunMember(user: AuthenticatedUser, db: Queryable = pool): Promise<{ role: UserRole; personal: boolean }> {
  const result = await db.query<{ role: UserRole; personal: boolean }>(
    `SELECT m.role, (o.personal_owner_id IS NOT NULL) AS personal
     FROM team_memberships m JOIN users u ON u.id = m.user_id AND u.is_active
     JOIN orgs o ON o.id = m.org_id
     JOIN auth_sessions s ON s.id = $3 AND s.user_id = u.id AND s.active_org_id = m.org_id
       AND s.revoked_at IS NULL AND s.expires_at > now()
     WHERE m.user_id = $1 AND m.org_id = $2 AND m.is_active
     FOR SHARE OF m, u, s, o`,
    [user.id, user.org_id, user.session_id],
  );
  if (!result.rows[0]) throw forbidden("Your session or team membership is no longer active");
  return result.rows[0];
}

export async function getTeamReview(user: AuthenticatedUser, runId: string, db: Queryable = pool) {
  const member = await activeRunMember(user, db);
  const result = await db.query<{ revision: string | null; status: string }>(
    "SELECT run_review_revision(r) AS revision, status FROM agent_runs r WHERE id = $1 AND org_id = $2",
    [runId, user.org_id],
  );
  const run = result.rows[0];
  if (!run) throw notFound("Run not found");
  const history = await db.query<ReviewRow>(
    "SELECT id::text, revision, reviewer_user_id, decision, comment, created_at FROM run_reviews WHERE run_id = $1 ORDER BY id DESC",
    [runId],
  );
  const items = history.rows.map((row) => ({ ...row, created_at: row.created_at.toISOString() }));
  return {
    revision: run.revision,
    can_review: !member.personal && Boolean(run.revision) && (
      (run.status === "prepared" && hasRole(member.role, pushRoles)) ||
      (run.status === "ready_for_test" && member.role === "super_admin")
    ),
    decision: items.find((item) => item.revision === run.revision) ?? null,
    items,
  };
}

export async function submitTeamReview(user: AuthenticatedUser, runId: string, input: { revision: string; decision: Decision; comment?: string }) {
  return inTransaction((db) => recordTeamReview(db, user, runId, input));
}

/** Uses the caller's transaction so confirmation and push queueing can commit together. */
export async function recordTeamReview(db: Queryable, user: AuthenticatedUser, runId: string, input: { revision: string; decision: Decision; comment?: string }) {
  if (input.decision === "changes_requested" && !input.comment?.trim()) throw conflict("A reason is required when requesting changes");
  const member = await activeRunMember(user, db);
  const locked = await db.query<{ revision: string | null; status: string; fix_patch: string | null; review_diff: { truncated: boolean; files: Array<{ binary: boolean }> } | null }>(
    "SELECT run_review_revision(r) AS revision, status, fix_patch, review_diff FROM agent_runs r WHERE id = $1 AND org_id = $2 FOR UPDATE",
    [runId, user.org_id],
  );
  const run = locked.rows[0];
  if (!run) throw notFound("Run not found");
  if (member.personal || !((run.status === "prepared" && hasRole(member.role, pushRoles)) ||
    (run.status === "ready_for_test" && member.role === "super_admin"))) {
    throw forbidden("Your current team role cannot review this run");
  }
  if (!run.revision || run.revision !== input.revision) throw conflict("The run changed; refresh and review the current revision");
  if (input.decision === "approved" && (!run.review_diff || run.review_diff.truncated !== false ||
    !Array.isArray(run.review_diff.files) || run.review_diff.files.length === 0 || run.review_diff.files.some((file) => file.binary))) {
    throw conflict("The full diff is not available for review; request changes instead");
  }
  if (input.decision === "approved" && run.fix_patch && !isDeepStrictEqual(captureReviewDiff(run.fix_patch), run.review_diff)) {
    throw conflict("The saved diff does not match the saved patch; request changes instead");
  }
  await db.query(
    "INSERT INTO run_reviews (run_id, revision, reviewer_user_id, decision, comment) VALUES ($1, $2, $3, $4, $5)",
    [runId, run.revision, user.id, input.decision, input.comment?.trim() || null],
  );
  await audit(user.org_id, user.email, `run.review.${input.decision}`, { run_id: runId, revision: run.revision }, db);
  await notifyRun(runId, input.decision === "approved" ? "review_approved" : "review_changes_requested", {}, db);
  return getTeamReview(user, runId, db);
}

export async function assertCurrentApproval(db: Queryable, runId: string, revision: string | null): Promise<void> {
  if (!revision) throw conflict("The saved revision is unavailable for review");
  const result = await db.query<{ decision: Decision }>(
    `SELECT rr.decision FROM (SELECT * FROM run_reviews WHERE run_id = $1 AND revision = $2 ORDER BY id DESC LIMIT 1) rr
     JOIN agent_runs r ON r.id = rr.run_id
     JOIN team_memberships m ON m.user_id = rr.reviewer_user_id AND m.org_id = r.org_id AND m.is_active
     JOIN users u ON u.id = m.user_id AND u.is_active
     WHERE m.role = ANY(CASE WHEN r.commit_sha IS NULL THEN ARRAY['developer','super_admin'] ELSE ARRAY['super_admin'] END)
     FOR SHARE OF m, u`,
    [runId, revision],
  );
  if (result.rows[0]?.decision !== "approved") throw conflict("The current revision requires an explicit review approval");
}
