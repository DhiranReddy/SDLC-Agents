import { z } from "zod";
import { audit } from "../audit.js";
import { settings } from "../config.js";
import { pool, type Queryable } from "../db.js";
import { AppError } from "../errors.js";
import type { AuthenticatedUser } from "../models.js";
import { modelLabel } from "../chat/options.js";
import { estimateCost, parsePrices, priceFor, type PriceTable } from "./prices.js";

export const FIX_RUNS = "fix_runs";
const DAY_MS = 86_400_000;

export const budgetBody = z.object({
  monthly_token_budget: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable(),
});

/** Token usage grouped by day, source, model, project and user. */
export interface UsageRow {
  day: string;
  source: "chat" | "run";
  model: string;
  project_id: string | null;
  user_id: string | null;
  requests: number;
  input_tokens: number;
  output_tokens: number;
}

interface Tally {
  requests: number;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  cost: number | null;
}

export interface Breakdown extends Tally {
  key: string | null;
  label: string;
}

export interface UsageSummary {
  days: number;
  since: string;
  scope: "org" | "self";
  totals: Tally & { chat_tokens: number; run_tokens: number; chat_replies: number; runs: number; cost_partial: boolean };
  by_model: Array<Breakdown & { source: "chat" | "run" }>;
  by_project: Breakdown[];
  by_user: Breakdown[];
  daily: Array<{ date: string; input_tokens: number; output_tokens: number; chat_tokens: number; run_tokens: number; total_tokens: number }>;
  runs_by_status: Array<{ status: string; count: number }>;
  budget: { monthly_token_budget: number | null; month_to_date_tokens: number; percent_used: number | null; month_start: string };
  prices_configured: boolean;
}

/** First UTC midnight of a `days`-long window ending today. */
export function windowStart(days: number, now = new Date()): Date {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return new Date(today - (days - 1) * DAY_MS);
}

export function monthStart(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

const emptyTally = (): Tally => ({ requests: 0, input_tokens: 0, output_tokens: 0, total_tokens: 0, cost: null });

function rowCost(row: UsageRow, prices: PriceTable | null, runModel: string): number | null {
  return estimateCost(priceFor(prices, row.source === "run" ? runModel : row.model), row.input_tokens, row.output_tokens);
}

function add(tally: Tally, row: UsageRow, cost: number | null): void {
  tally.requests += row.requests;
  tally.input_tokens += row.input_tokens;
  tally.output_tokens += row.output_tokens;
  tally.total_tokens += row.input_tokens + row.output_tokens;
  if (cost !== null) tally.cost = Math.round(((tally.cost ?? 0) + cost) * 10_000) / 10_000;
}

/** Folds grouped usage rows into totals, breakdowns and a gap-free daily series. */
export function aggregateUsage(
  rows: UsageRow[],
  options: {
    since: Date;
    days: number;
    prices: PriceTable | null;
    runModel?: string;
    projectNames?: Map<string, string>;
    userNames?: Map<string, string>;
  },
): Pick<UsageSummary, "totals" | "by_model" | "by_project" | "by_user" | "daily"> {
  const runModel = options.runModel ?? settings.AGENT_FIX_MODEL ?? settings.ANTHROPIC_MODEL;
  const totals = { ...emptyTally(), chat_tokens: 0, run_tokens: 0, chat_replies: 0, runs: 0, cost_partial: false };
  const models = new Map<string, Breakdown & { source: "chat" | "run" }>();
  const projects = new Map<string | null, Breakdown>();
  const users = new Map<string | null, Breakdown>();
  const daily = new Map<string, UsageSummary["daily"][number]>();
  for (let i = 0; i < options.days; i += 1) {
    const date = new Date(options.since.getTime() + i * DAY_MS).toISOString().slice(0, 10);
    daily.set(date, { date, input_tokens: 0, output_tokens: 0, chat_tokens: 0, run_tokens: 0, total_tokens: 0 });
  }

  for (const row of rows) {
    const cost = rowCost(row, options.prices, runModel);
    const tokens = row.input_tokens + row.output_tokens;
    add(totals, row, cost);
    if (cost === null && tokens > 0) totals.cost_partial = true;
    if (row.source === "chat") {
      totals.chat_tokens += tokens;
      totals.chat_replies += row.requests;
    } else {
      totals.run_tokens += tokens;
      totals.runs += row.requests;
    }

    const modelKey = row.source === "run" ? FIX_RUNS : row.model;
    if (!models.has(modelKey)) {
      models.set(modelKey, {
        key: modelKey,
        label: row.source === "run" ? "Fix runs" : row.model === "unknown" ? "Unknown model" : modelLabel(row.model),
        source: row.source,
        ...emptyTally(),
      });
    }
    add(models.get(modelKey)!, row, cost);

    if (!projects.has(row.project_id)) {
      projects.set(row.project_id, {
        key: row.project_id,
        label: row.project_id ? options.projectNames?.get(row.project_id) ?? "Deleted project" : "No project",
        ...emptyTally(),
      });
    }
    add(projects.get(row.project_id)!, row, cost);

    if (!users.has(row.user_id)) {
      users.set(row.user_id, {
        key: row.user_id,
        label: row.user_id ? options.userNames?.get(row.user_id) ?? "Former member" : "Former member",
        ...emptyTally(),
      });
    }
    add(users.get(row.user_id)!, row, cost);

    const day = daily.get(row.day);
    if (day) {
      day.input_tokens += row.input_tokens;
      day.output_tokens += row.output_tokens;
      day.total_tokens += tokens;
      if (row.source === "chat") day.chat_tokens += tokens;
      else day.run_tokens += tokens;
    }
  }
  if (totals.cost === null) totals.cost_partial = false;
  const byTokens = (a: Breakdown, b: Breakdown) => b.total_tokens - a.total_tokens || b.requests - a.requests;
  return {
    totals,
    by_model: [...models.values()].sort(byTokens),
    by_project: [...projects.values()].sort(byTokens),
    by_user: [...users.values()].sort(byTokens),
    daily: [...daily.values()],
  };
}

const usageEvents = `
  SELECT 'chat' AS source, m.created_at, COALESCE(m.model, 'unknown') AS model, s.project_id, s.user_id,
         m.input_tokens::bigint AS input_tokens, m.output_tokens::bigint AS output_tokens
  FROM chat_messages m JOIN chat_sessions s ON s.id = m.session_id
  WHERE s.org_id = $1 AND m.created_at >= $2 AND (m.input_tokens > 0 OR m.output_tokens > 0)
    AND ($3::uuid IS NULL OR s.user_id = $3)
  UNION ALL
  SELECT 'run', r.created_at, '${FIX_RUNS}', r.project_id, r.requested_by_id, r.input_tokens, r.output_tokens
  FROM agent_runs r
  WHERE r.org_id = $1 AND r.created_at >= $2 AND ($3::uuid IS NULL OR r.requested_by_id = $3)`;

export async function usageRows(orgId: string, since: Date, userId: string | null, db: Queryable = pool): Promise<UsageRow[]> {
  const result = await db.query<{ day: string; source: "chat" | "run"; model: string; project_id: string | null; user_id: string | null; requests: number; input_tokens: string; output_tokens: string }>(
    `SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, source, model, project_id, user_id,
            count(*)::int AS requests, sum(input_tokens)::bigint AS input_tokens, sum(output_tokens)::bigint AS output_tokens
     FROM (${usageEvents}) ev
     GROUP BY 1, 2, 3, 4, 5`,
    [orgId, since, userId],
  );
  return result.rows.map((row) => ({ ...row, input_tokens: Number(row.input_tokens), output_tokens: Number(row.output_tokens) }));
}

export async function usageSummary(user: AuthenticatedUser, days: number, db: Queryable = pool, now = new Date()): Promise<UsageSummary> {
  const since = windowStart(days, now);
  const scopedUser = user.role === "super_admin" ? null : user.id;
  const rows = await usageRows(user.org_id, since, scopedUser, db);
  const projectIds = [...new Set(rows.map((row) => row.project_id).filter((id): id is string => Boolean(id)))];
  const userIds = [...new Set(rows.map((row) => row.user_id).filter((id): id is string => Boolean(id)))];
  const month = monthStart(now);
  const [projectNames, userNames, statuses, org, monthTokens] = await Promise.all([
    db.query<{ id: string; name: string }>("SELECT id, name FROM projects WHERE org_id = $1 AND id = ANY($2::uuid[])", [user.org_id, projectIds]),
    db.query<{ id: string; label: string }>(
      `SELECT u.id, COALESCE(u.name, u.email) AS label FROM users u
       JOIN team_memberships m ON m.user_id = u.id AND m.org_id = $1 WHERE u.id = ANY($2::uuid[])`,
      [user.org_id, userIds],
    ),
    db.query<{ status: string; count: number }>(
      `SELECT status, count(*)::int AS count FROM agent_runs
       WHERE org_id = $1 AND created_at >= $2 AND ($3::uuid IS NULL OR requested_by_id = $3)
       GROUP BY status ORDER BY count DESC, status`,
      [user.org_id, since, scopedUser],
    ),
    db.query<{ monthly_token_budget: string | null }>("SELECT monthly_token_budget FROM orgs WHERE id = $1", [user.org_id]),
    // The budget applies to the whole org, so month-to-date is org-wide for everyone.
    db.query<{ tokens: string | null }>(`SELECT sum(input_tokens + output_tokens)::bigint AS tokens FROM (${usageEvents}) ev`, [user.org_id, month, null]),
  ]);
  const prices = parsePrices();
  const aggregated = aggregateUsage(rows, {
    since,
    days,
    prices,
    projectNames: new Map(projectNames.rows.map((row) => [row.id, row.name])),
    userNames: new Map(userNames.rows.map((row) => [row.id, row.label])),
  });
  const budget = org.rows[0]?.monthly_token_budget ? Number(org.rows[0].monthly_token_budget) : null;
  const monthToDate = Number(monthTokens.rows[0]?.tokens ?? 0);
  return {
    days,
    since: since.toISOString(),
    scope: scopedUser ? "self" : "org",
    ...aggregated,
    runs_by_status: statuses.rows,
    budget: {
      monthly_token_budget: budget,
      month_to_date_tokens: monthToDate,
      percent_used: budget ? Math.round((monthToDate / budget) * 1000) / 10 : null,
      month_start: month.toISOString(),
    },
    prices_configured: prices !== null,
  };
}

/** HTTP 402: the org has used its monthly token budget, so no new chat replies or fix runs start until it resets or is raised. */
export class BudgetExhausted extends AppError {
  constructor(readonly used: number, readonly budget: number, readonly resetsAt: Date) {
    super(402, `Your organisation has used its monthly AI token budget (${used.toLocaleString("en-US")} of ${budget.toLocaleString("en-US")} tokens). `
      + `New chat replies and fix runs are paused until it resets on ${resetsAt.toISOString().slice(0, 10)}, or a Super admin raises the budget on the Usage page.`);
  }
}

/** Refuses new chat turns and fix runs once the org's month-to-date tokens reach its budget (no budget = unlimited). */
export async function assertWithinBudget(orgId: string, db: Queryable = pool, now = new Date()): Promise<void> {
  const org = await db.query<{ monthly_token_budget: string | null }>("SELECT monthly_token_budget FROM orgs WHERE id = $1", [orgId]);
  const budget = org.rows[0]?.monthly_token_budget ? Number(org.rows[0].monthly_token_budget) : null;
  if (!budget) return;
  const month = monthStart(now);
  const used = await db.query<{ tokens: string | null }>(`SELECT sum(input_tokens + output_tokens)::bigint AS tokens FROM (${usageEvents}) ev`, [orgId, month, null]);
  const tokens = Number(used.rows[0]?.tokens ?? 0);
  if (tokens >= budget) {
    throw new BudgetExhausted(tokens, budget, new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 1)));
  }
}

export async function setBudget(user: AuthenticatedUser, budget: number | null, db: Queryable = pool): Promise<{ monthly_token_budget: number | null }> {
  const previous = await db.query<{ monthly_token_budget: string | null }>(
    `UPDATE orgs o SET monthly_token_budget = $2 FROM (SELECT monthly_token_budget FROM orgs WHERE id = $1) old
     WHERE o.id = $1 RETURNING old.monthly_token_budget`,
    [user.org_id, budget],
  );
  const from = previous.rows[0]?.monthly_token_budget ? Number(previous.rows[0].monthly_token_budget) : null;
  await audit(user.org_id, user.email, "usage.budget_update", { from, to: budget }, db);
  return { monthly_token_budget: budget };
}
