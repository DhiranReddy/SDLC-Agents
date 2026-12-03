import { pool, type Queryable } from "../db.js";
import type { UserRole } from "../models.js";

export interface MemberActivity {
  user_id: string;
  name: string | null;
  email: string;
  role: UserRole;
  is_active: boolean;
  last_sign_in_at: string | null;
  last_active_at: string | null;
  sessions: number;
  active_minutes: number;
  prompts: number;
  runs_started: number;
  runs_pushed: number;
  runs_failed: number;
  prs_raised: number;
  prs_closed: number;
  tokens: number;
}

export interface TeamHealth {
  period_days: number;
  runs: { total: number; active: number; prepared: number; pushed: number; failed: number; cancelled: number; needs_input: number };
  success_rate: number | null;
  avg_run_minutes: number | null;
  prompts: number;
  active_users: number;
  tokens: number;
  failures: Array<{ run_id: string; ticket_id: string; project: string; error: string | null; finished_at: string | null }>;
}

const pushedStatuses = ["ready_for_test", "pr_raised", "merged", "closed"];

/** Per-member activity in this team; session time counts bounded authenticated activity intervals. */
export async function memberActivity(orgId: string, days: number, db: Queryable = pool): Promise<MemberActivity[]> {
  const result = await db.query<Omit<MemberActivity, "last_sign_in_at" | "last_active_at"> & { last_sign_in_at: Date | null; last_active_at: Date | null }>(
    `WITH since AS (SELECT now() - make_interval(days => $2) AS at),
     s AS (
       SELECT s.user_id, count(*)::int AS sessions, max(a.first_used_at) AS last_sign_in_at, max(a.last_used_at) AS last_active_at,
              (COALESCE(sum(a.active_seconds), 0) / 60)::int AS active_minutes
       FROM team_session_activity a JOIN auth_sessions s ON s.id = a.session_id, since
       WHERE a.org_id = $1 AND a.first_used_at >= since.at GROUP BY s.user_id),
     p AS (
       SELECT cs.user_id, count(*)::int AS prompts FROM chat_messages cm JOIN chat_sessions cs ON cs.id = cm.session_id, since
       WHERE cs.org_id = $1 AND cm.role = 'user' AND cm.created_at >= since.at GROUP BY cs.user_id),
     r AS (
       SELECT r.requested_by_id AS user_id, count(*)::int AS runs_started,
              count(*) FILTER (WHERE r.status = 'failed')::int AS runs_failed,
              COALESCE(sum(r.input_tokens + r.output_tokens), 0)::bigint AS run_tokens
       FROM agent_runs r, since WHERE r.org_id = $1 AND r.created_at >= since.at GROUP BY r.requested_by_id),
     pushed AS (
       SELECT COALESCE(r.push_requested_by_id, r.requested_by_id) AS user_id, count(*)::int AS runs_pushed
       FROM agent_runs r, since WHERE r.org_id = $1 AND r.created_at >= since.at AND r.status = ANY($3) GROUP BY 1),
     prs AS (
       SELECT u.user_id, count(*) FILTER (WHERE u.kind = 'raised')::int AS prs_raised, count(*) FILTER (WHERE u.kind = 'closed')::int AS prs_closed
       FROM (SELECT pr_raised_by_id AS user_id, 'raised' AS kind FROM agent_runs, since WHERE org_id = $1 AND pr_raised_by_id IS NOT NULL AND created_at >= since.at
             UNION ALL
             SELECT pr_closed_by_id, 'closed' FROM agent_runs, since WHERE org_id = $1 AND pr_closed_by_id IS NOT NULL AND created_at >= since.at) u
       GROUP BY u.user_id),
     c AS (
       SELECT cs.user_id, COALESCE(sum(cm.input_tokens + cm.output_tokens), 0)::bigint AS chat_tokens
       FROM chat_messages cm JOIN chat_sessions cs ON cs.id = cm.session_id, since
       WHERE cs.org_id = $1 AND cm.created_at >= since.at GROUP BY cs.user_id)
     SELECT u.id AS user_id, u.name, u.email, m.role, m.is_active, s.last_sign_in_at, s.last_active_at,
            COALESCE(s.sessions, 0) AS sessions, COALESCE(s.active_minutes, 0) AS active_minutes, COALESCE(p.prompts, 0) AS prompts,
            COALESCE(r.runs_started, 0) AS runs_started, COALESCE(pushed.runs_pushed, 0) AS runs_pushed, COALESCE(r.runs_failed, 0) AS runs_failed,
            COALESCE(prs.prs_raised, 0) AS prs_raised, COALESCE(prs.prs_closed, 0) AS prs_closed,
            (COALESCE(r.run_tokens, 0) + COALESCE(c.chat_tokens, 0))::bigint AS tokens
     FROM team_memberships m JOIN users u ON u.id = m.user_id
     LEFT JOIN s ON s.user_id = u.id LEFT JOIN p ON p.user_id = u.id LEFT JOIN r ON r.user_id = u.id
     LEFT JOIN pushed ON pushed.user_id = u.id LEFT JOIN prs ON prs.user_id = u.id LEFT JOIN c ON c.user_id = u.id
     WHERE m.org_id = $1
     ORDER BY s.last_active_at DESC NULLS LAST, lower(COALESCE(u.name, u.email))`,
    [orgId, days, pushedStatuses],
  );
  return result.rows.map((row) => ({
    ...row,
    tokens: Number(row.tokens),
    last_sign_in_at: row.last_sign_in_at?.toISOString() ?? null,
    last_active_at: row.last_active_at?.toISOString() ?? null,
  }));
}

/** Team-wide run health over the last `days` days. */
export async function teamHealth(orgId: string, days: number, db: Queryable = pool): Promise<TeamHealth> {
  const runs = await db.query<{
    total: number; active: number; prepared: number; pushed: number; failed: number; cancelled: number; needs_input: number;
    avg_minutes: number | null; tokens: string;
  }>(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE status IN ('queued','cloning','preparing','fixing','verifying','pushing'))::int AS active,
            count(*) FILTER (WHERE status = 'prepared')::int AS prepared,
            count(*) FILTER (WHERE status = ANY($3))::int AS pushed,
            count(*) FILTER (WHERE status = 'failed')::int AS failed,
            count(*) FILTER (WHERE status = 'cancelled')::int AS cancelled,
            count(*) FILTER (WHERE status = 'needs_input')::int AS needs_input,
            round((avg(EXTRACT(EPOCH FROM (finished_at - started_at))) FILTER (WHERE finished_at IS NOT NULL AND started_at IS NOT NULL) / 60)::numeric, 1)::float AS avg_minutes,
            COALESCE(sum(input_tokens + output_tokens), 0)::text AS tokens
     FROM agent_runs WHERE org_id = $1 AND created_at >= now() - make_interval(days => $2)`,
    [orgId, days, pushedStatuses],
  );
  const chat = await db.query<{ prompts: number; users: number; tokens: string }>(
    `SELECT count(*) FILTER (WHERE cm.role = 'user')::int AS prompts, count(DISTINCT cs.user_id)::int AS users,
            COALESCE(sum(cm.input_tokens + cm.output_tokens), 0)::text AS tokens
     FROM chat_messages cm JOIN chat_sessions cs ON cs.id = cm.session_id
     WHERE cs.org_id = $1 AND cm.created_at >= now() - make_interval(days => $2)`,
    [orgId, days],
  );
  const failures = await db.query<{ run_id: string; ticket_id: string; project: string; error: string | null; finished_at: Date | null }>(
    `SELECT r.id AS run_id, r.ticket_snapshot->>'ticket_id' AS ticket_id, p.name AS project, left(r.error, 500) AS error, r.finished_at
     FROM agent_runs r JOIN projects p ON p.id = r.project_id
     WHERE r.org_id = $1 AND r.status = 'failed' AND r.created_at >= now() - make_interval(days => $2)
     ORDER BY r.created_at DESC LIMIT 10`,
    [orgId, days],
  );
  const row = runs.rows[0];
  const finished = row.pushed + row.prepared + row.failed;
  return {
    period_days: days,
    runs: { total: row.total, active: row.active, prepared: row.prepared, pushed: row.pushed, failed: row.failed, cancelled: row.cancelled, needs_input: row.needs_input },
    success_rate: finished ? Math.round(((row.pushed + row.prepared) / finished) * 1000) / 10 : null,
    avg_run_minutes: row.avg_minutes,
    prompts: chat.rows[0].prompts,
    active_users: chat.rows[0].users,
    tokens: Number(row.tokens) + Number(chat.rows[0].tokens),
    failures: failures.rows.map((item) => ({ ...item, finished_at: item.finished_at?.toISOString() ?? null })),
  };
}

export interface SessionEntry {
  id: string;
  user_id: string;
  name: string | null;
  email: string;
  signed_in_at: string;
  last_active_at: string;
  ended_at: string | null;
  status: "active" | "signed_out" | "expired";
  ended_reason: string | null;
  duration_minutes: number;
  ip: string | null;
  user_agent: string | null;
}

/** Sessions actually used in this team; never expose account-wide sign-in timestamps. */
export async function listSessions(orgId: string, query: { user_id?: string; before?: string; limit: number }, db: Queryable = pool): Promise<{ items: SessionEntry[]; next_before: string | null }> {
  const result = await db.query<{
    id: string; user_id: string; name: string | null; email: string; created_at: Date; last_used_at: Date; revoked_at: Date | null;
    revoked_reason: string | null; expires_at: Date; ip: string | null; user_agent: string | null; active_seconds: number;
  }>(
    `SELECT s.id, s.user_id, u.name, u.email, a.first_used_at AS created_at, a.last_used_at,
            CASE WHEN s.revoked_at IS NOT NULL OR s.active_org_id IS DISTINCT FROM a.org_id THEN a.last_used_at END AS revoked_at,
            CASE WHEN s.active_org_id IS DISTINCT FROM a.org_id THEN 'team_switched' ELSE s.revoked_reason END AS revoked_reason,
            s.expires_at, s.ip, s.user_agent, a.active_seconds
     FROM team_session_activity a JOIN auth_sessions s ON s.id = a.session_id JOIN users u ON u.id = s.user_id
     JOIN team_memberships m ON m.user_id = s.user_id AND m.org_id = a.org_id AND m.is_active
     WHERE a.org_id = $1 AND ($2::uuid IS NULL OR s.user_id = $2) AND ($3::timestamptz IS NULL OR a.first_used_at < $3)
     ORDER BY a.first_used_at DESC LIMIT $4`,
    [orgId, query.user_id ?? null, query.before ?? null, query.limit + 1],
  );
  const rows = result.rows.slice(0, query.limit);
  const now = Date.now();
  return {
    items: rows.map((row) => {
      const ended = row.revoked_at ?? (row.expires_at.getTime() <= now ? row.expires_at : null);
      return {
        id: row.id,
        user_id: row.user_id,
        name: row.name,
        email: row.email,
        signed_in_at: row.created_at.toISOString(),
        last_active_at: row.last_used_at.toISOString(),
        ended_at: ended?.toISOString() ?? null,
        status: row.revoked_at ? "signed_out" : ended ? "expired" : "active",
        ended_reason: row.revoked_reason,
        duration_minutes: Math.max(0, Math.round(row.active_seconds / 60)),
        ip: row.ip,
        user_agent: row.user_agent,
      };
    }),
    next_before: result.rows.length > query.limit ? rows[rows.length - 1].created_at.toISOString() : null,
  };
}

export interface PromptEntry {
  id: number;
  user_id: string;
  name: string | null;
  email: string;
  chat_id: string;
  chat_title: string;
  project: string | null;
  content: string;
  created_at: string;
}

/** Prompts (user chat messages) sent in the team, newest first. `before` pages by message id. */
export async function listPrompts(orgId: string, query: { user_id?: string; before?: number; search?: string; limit: number }, db: Queryable = pool): Promise<{ items: PromptEntry[]; next_before: number | null }> {
  const result = await db.query<{
    id: string; user_id: string; name: string | null; email: string; chat_id: string; chat_title: string; project: string | null; content: string; created_at: Date;
  }>(
    `SELECT cm.id, cs.user_id, u.name, u.email, cs.id AS chat_id, cs.title AS chat_title, p.name AS project, cm.content, cm.created_at
     FROM chat_messages cm JOIN chat_sessions cs ON cs.id = cm.session_id JOIN users u ON u.id = cs.user_id
     LEFT JOIN projects p ON p.id = cs.project_id
     WHERE cs.org_id = $1 AND cm.role = 'user' AND ($2::uuid IS NULL OR cs.user_id = $2) AND ($3::bigint IS NULL OR cm.id < $3)
       AND ($4::text IS NULL OR cm.content ILIKE '%' || $4 || '%')
     ORDER BY cm.id DESC LIMIT $5`,
    [orgId, query.user_id ?? null, query.before ?? null, query.search ?? null, query.limit + 1],
  );
  const rows = result.rows.slice(0, query.limit);
  return {
    items: rows.map((row) => ({ ...row, id: Number(row.id), created_at: row.created_at.toISOString() })),
    next_before: result.rows.length > query.limit ? Number(rows[rows.length - 1].id) : null,
  };
}
