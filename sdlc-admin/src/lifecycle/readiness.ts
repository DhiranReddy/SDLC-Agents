import { z } from "zod";
import { audit } from "../audit.js";
import { pool } from "../db.js";
import { AppError, notFound } from "../errors.js";
import { requestJson, type FetchLike } from "../http.js";
import type { AuthenticatedUser } from "../models.js";
import { loadProject, scmClientFor } from "../projects.js";
import { evaluateQuality } from "../quality/service.js";
import { scanText } from "../secretscan.js";
import { sanitizeSandboxText } from "../runs/workspace.js";

const sha = z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/i);
const pullSchema = z.object({
  head: z.object({ sha, ref: z.string(), repo: z.object({ id: z.number() }).nullable() }),
  base: z.object({ ref: z.string(), repo: z.object({ id: z.number() }) }),
  state: z.enum(["open", "closed"]), merged: z.boolean(), draft: z.boolean().optional(),
  mergeable: z.boolean().nullable(), mergeable_state: z.string(),
});
const requiredCheck = z.object({ context: z.string(), app_id: z.number().nullable().optional() });
const reviewPolicy = z.object({
  required_approving_review_count: z.number().int().nonnegative().optional(),
  require_code_owner_reviews: z.boolean().optional(),
  require_last_push_approval: z.boolean().optional(),
});
const protectionSchema = z.object({
  required_status_checks: z.object({ contexts: z.array(z.string()).optional(), checks: z.array(requiredCheck).optional() }).nullish(),
  required_pull_request_reviews: reviewPolicy.nullish(),
});
const rulesSchema = z.array(z.object({
  type: z.string(),
  parameters: z.object({
    required_status_checks: z.array(z.object({ context: z.string(), integration_id: z.number().nullable().optional() })).optional(),
    required_approving_review_count: z.number().int().nonnegative().optional(),
    require_code_owner_review: z.boolean().optional(),
    require_last_push_approval: z.boolean().optional(),
  }).optional(),
}));
const checksSchema = z.object({
  total_count: z.number().int().nonnegative(),
  check_runs: z.array(z.object({
    name: z.string(), head_sha: sha, status: z.string(), conclusion: z.string().nullable(),
    app: z.object({ id: z.number() }).nullable().optional(),
  })),
});
const statusesSchema = z.object({
  total_count: z.number().int().nonnegative(),
  statuses: z.array(z.object({ context: z.string(), state: z.string() })),
});
const reviewsSchema = z.array(z.object({
  id: z.number(), user: z.object({ login: z.string() }).nullable(),
  state: z.string(), commit_id: sha.nullable(),
}));
export interface Readiness {
  run_id: string;
  head_sha: string;
  checked_at: string;
  status: "ready" | "blocked" | "unknown";
  merged: boolean;
  reasons: string[];
  checks: Array<{ name: string; state: string }>;
  approvals: number;
  required_approvals: number;
  quality: { status: "passed" | "failed" | "not_configured"; reasons: string[] };
}
type Evidence = {
  pull: z.infer<typeof pullSchema>;
  checks: z.infer<typeof checksSchema>;
  statuses: z.infer<typeof statusesSchema>;
  reviews: z.infer<typeof reviewsSchema>;
  protection: z.infer<typeof protectionSchema> | null;
  rules: z.infer<typeof rulesSchema> | null;
};
const safe = (value: string) => scanText(value).length ? "[REDACTED]" : sanitizeSandboxText(value).slice(0, 300);
const passing = new Set(["success", "neutral", "skipped"]);

export function assessReadiness(e: Evidence): Omit<Readiness, "run_id" | "checked_at" | "quality"> {
  const reasons: string[] = [];
  let unknown = false;
  const uncertain = (reason: string) => { reasons.push(reason); unknown = true; };
  if (e.pull.draft) reasons.push("The pull request is a draft.");
  if (e.pull.state !== "open" && !e.pull.merged) reasons.push("The pull request was closed without merging.");
  if (!e.pull.merged) {
    if (e.pull.mergeable === null || e.pull.mergeable_state === "unknown") uncertain("GitHub has not finished computing mergeability.");
    else if (!e.pull.mergeable || e.pull.mergeable_state !== "clean") reasons.push(`GitHub merge state: ${safe(e.pull.mergeable_state)}.`);
  }
  if (e.checks.total_count > e.checks.check_runs.length || e.statuses.total_count > e.statuses.statuses.length || e.reviews.length >= 100) {
    uncertain("Provider evidence exceeds the bounded response; completeness cannot be established.");
  }
  if (!e.protection) uncertain("Branch protection could not be verified; missing protection and missing permission cannot be distinguished.");
  if (!e.rules) uncertain("Repository rulesets could not be verified.");
  const required: Array<{ context: string; app_id?: number | null }> = [];
  required.push(...(e.protection?.required_status_checks?.checks ?? []));
  for (const context of e.protection?.required_status_checks?.contexts ?? []) {
    if (!required.some((check) => check.context === context)) required.push({ context });
  }
  let requiredApprovals = e.protection?.required_pull_request_reviews?.required_approving_review_count ?? 0;
  let specialReviews = Boolean(e.protection?.required_pull_request_reviews?.require_code_owner_reviews || e.protection?.required_pull_request_reviews?.require_last_push_approval);
  for (const rule of e.rules ?? []) {
    if (rule.type === "required_status_checks") {
      required.push(...(rule.parameters?.required_status_checks ?? []).map((check) => ({ context: check.context, app_id: check.integration_id })));
    } else if (rule.type === "pull_request") {
      requiredApprovals = Math.max(requiredApprovals, rule.parameters?.required_approving_review_count ?? 0);
      specialReviews ||= Boolean(rule.parameters?.require_code_owner_review || rule.parameters?.require_last_push_approval);
    } else if (!["deletion", "non_fast_forward"].includes(rule.type)) {
      uncertain(`Readiness cannot independently evaluate repository rule: ${safe(rule.type)}.`);
    }
  }
  if (specialReviews) uncertain("Code-owner or last-pusher approval requirements need provider-side confirmation.");
  const checks = [
    ...e.checks.check_runs.map((check) => ({ name: safe(check.name), state: check.status === "completed" ? check.conclusion ?? "unknown" : check.status })),
    ...e.statuses.statuses.map((status) => ({ name: safe(status.context), state: status.state })),
  ];
  if (e.checks.check_runs.some((check) => check.head_sha.toLowerCase() !== e.pull.head.sha.toLowerCase())) uncertain("A check run refers to another commit.");
  if (!checks.length) uncertain("No CI evidence was returned for this commit.");
  if (checks.some((check) => !passing.has(check.state))) reasons.push("One or more CI checks are pending, unsuccessful or unknown.");
  for (const expected of required) {
    const appBound = expected.app_id !== undefined && expected.app_id !== null && expected.app_id !== -1;
    const matchedChecks = e.checks.check_runs.filter((check) => check.name === expected.context && (!appBound || check.app?.id === expected.app_id));
    const matchedStatuses = appBound ? [] : e.statuses.statuses.filter((status) => status.context === expected.context);
    if (!matchedChecks.some((check) => check.status === "completed" && passing.has(check.conclusion ?? "")) &&
        !matchedStatuses.some((status) => status.state === "success")) reasons.push(`Required check is missing or not passing: ${safe(expected.context)}.`);
  }
  const latest = new Map<string, Evidence["reviews"][number]>();
  for (const review of [...e.reviews].sort((a, b) => a.id - b.id)) {
    if (review.user && ["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(review.state)) latest.set(review.user.login.toLowerCase(), review);
  }
  const approvals = [...latest.values()].filter((review) => review.state === "APPROVED" && review.commit_id?.toLowerCase() === e.pull.head.sha.toLowerCase()).length;
  if ([...latest.values()].some((review) => review.state === "CHANGES_REQUESTED")) reasons.push("A reviewer has outstanding requested changes.");
  if (approvals < requiredApprovals) reasons.push(`Current-commit approvals: ${approvals}/${requiredApprovals}.`);
  return { head_sha: e.pull.head.sha.toLowerCase(), merged: e.pull.merged, checks, approvals, required_approvals: requiredApprovals,
    status: unknown ? "unknown" : reasons.length ? "blocked" : "ready", reasons };
}

async function ownedRun(user: AuthenticatedUser, runId: string) {
  const result = await pool.query<{ project_id: string; pr_number: number | null; branch: string | null; base_branch: string }>(
    "SELECT project_id, pr_number, branch, base_branch FROM agent_runs WHERE id=$1 AND org_id=$2", [runId, user.org_id]);
  if (!result.rows[0]) throw notFound("Run not found");
  return result.rows[0];
}

export async function savedReadiness(user: AuthenticatedUser, runId: string) {
  await ownedRun(user, runId);
  const result = await pool.query<{ snapshot: Readiness }>("SELECT snapshot FROM pr_readiness_snapshots WHERE run_id=$1 AND org_id=$2", [runId, user.org_id]);
  return { snapshot: result.rows[0]?.snapshot ?? null, requires_refresh: true as const };
}

export async function refreshReadiness(user: AuthenticatedUser, runId: string, fetchImpl?: FetchLike): Promise<Readiness> {
  const run = await ownedRun(user, runId);
  if (!run.pr_number) throw new AppError(412, "This run has no pull request");
  const { repository } = await loadProject(run.project_id);
  if (repository.provider !== "github") throw new AppError(412, "PR readiness currently supports GitHub; Azure policy evidence is not implemented");
  const { ref, token } = await scmClientFor(repository, fetchImpl);
  const base = `https://api.github.com/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.name)}`;
  async function get<T>(path: string, schema: z.ZodType<T>): Promise<T> {
    const body = await requestJson<unknown>("GitHub", "read PR readiness", base + path, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" }, fetchImpl });
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new AppError(502, "GitHub returned invalid readiness evidence");
    return parsed.data;
  }
  async function policy<T>(path: string, schema: z.ZodType<T>): Promise<T | null> {
    try { return await get(path, schema); }
    catch (error) {
      if (error instanceof AppError && [403, 404].includes(error.statusCode)) return null;
      throw error;
    }
  }
  const pull = await get(`/pulls/${run.pr_number}`, pullSchema);
  const commit = encodeURIComponent(pull.head.sha);
  const branch = encodeURIComponent(pull.base.ref);
  const [checks, statuses, reviews, protection, rules] = await Promise.all([
    get(`/commits/${commit}/check-runs?per_page=100&filter=latest`, checksSchema),
    get(`/commits/${commit}/status?per_page=100`, statusesSchema),
    get(`/pulls/${run.pr_number}/reviews?per_page=100`, reviewsSchema),
    policy(`/branches/${branch}/protection`, protectionSchema),
    policy(`/rules/branches/${branch}`, rulesSchema),
  ]);
  const assessed = assessReadiness({ pull, checks, statuses, reviews, protection, rules });
  if (!run.branch || pull.head.ref !== run.branch || pull.base.ref !== run.base_branch || pull.head.repo?.id !== pull.base.repo.id) {
    assessed.status = "unknown";
    assessed.reasons.push("The PR repository or branches do not match this run's recorded same-repository change.");
  }
  const quality = await evaluateQuality(user.org_id, run.project_id, assessed.head_sha);
  if (quality.status === "failed") {
    assessed.status = "blocked";
    assessed.reasons.push(...quality.reasons);
  }
  const latest = await get(`/pulls/${run.pr_number}`, pullSchema);
  if (latest.head.sha !== pull.head.sha || latest.head.ref !== pull.head.ref || latest.head.repo?.id !== pull.head.repo?.id ||
      latest.base.ref !== pull.base.ref || latest.base.repo.id !== pull.base.repo.id || latest.state !== pull.state ||
      latest.merged !== pull.merged || latest.draft !== pull.draft || latest.mergeable !== pull.mergeable || latest.mergeable_state !== pull.mergeable_state) {
    assessed.status = "unknown";
    assessed.reasons.push("The pull request changed during refresh. Refresh again before relying on this snapshot.");
  }
  const snapshot: Readiness = { ...assessed, quality, run_id: runId, checked_at: new Date().toISOString() };
  await pool.query(
    `INSERT INTO pr_readiness_snapshots(run_id,org_id,head_sha,snapshot) VALUES($1,$2,$3,$4)
     ON CONFLICT(run_id) DO UPDATE SET head_sha=excluded.head_sha,snapshot=excluded.snapshot,checked_at=now()`,
    [runId, user.org_id, snapshot.head_sha, JSON.stringify(snapshot)]);
  await audit(user.org_id, user.email, "run.readiness.refresh", { run_id: runId, head_sha: snapshot.head_sha, status: snapshot.status });
  return snapshot;
}
