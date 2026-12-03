import { z } from "zod";
import { pool } from "../db.js";
import { AppError, notFound } from "../errors.js";
import { adminRoles, hasRole, type AuthenticatedUser } from "../models.js";
import { estimateCost, parsePrices, priceFor } from "../usage/prices.js";

export const analyticsQuery = z.object({
  days: z.coerce.number().int().min(1).max(365).default(30),
  environment: z.string().trim().min(1).max(100).default("production"),
});
interface RunMetric {
  id: string; status: string; model_id: string | null; created_at: Date; merged_at: Date | null;
  input_tokens: string; output_tokens: string;
}
interface HealthMetric { service: string; status: string; observed_at: Date }
export function recoveryDurations(observations: HealthMetric[]) {
  const incidents = new Map<string, number>();
  const recovered: number[] = [];
  for (const observation of [...observations].sort((a, b) => a.observed_at.getTime() - b.observed_at.getTime())) {
    if (["degraded", "unhealthy"].includes(observation.status) && !incidents.has(observation.service)) {
      incidents.set(observation.service, observation.observed_at.getTime());
    } else if (observation.status === "healthy" && incidents.has(observation.service)) {
      recovered.push((observation.observed_at.getTime() - incidents.get(observation.service)!) / 1000);
      incidents.delete(observation.service);
    }
  }
  return { recovered, unresolved: incidents.size };
}
const mean = (values: number[]) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
export async function deliveryAnalytics(user: AuthenticatedUser, projectId: string, query: z.infer<typeof analyticsQuery>) {
  const { days, environment } = analyticsQuery.parse(query);
  const project = await pool.query("SELECT 1 FROM projects WHERE id=$1 AND org_id=$2", [projectId, user.org_id]);
  if (!project.rowCount) throw notFound("Project not found");
  if (!hasRole(user.role, adminRoles)) throw new AppError(403, "Delivery cost analytics require Super admin access");
  const until = new Date();
  const since = new Date(until.getTime() - days * 86_400_000);
  const params = [user.org_id, projectId, since, until];
  const [runs, deployments, health, legacy] = await Promise.all([
    pool.query<RunMetric>(
      `SELECT id,status,model_id,created_at,merged_at,input_tokens::text,output_tokens::text FROM agent_runs
       WHERE org_id=$1 AND project_id=$2 AND created_at >= $3 AND created_at <= $4 ORDER BY created_at LIMIT 20001`, params),
    pool.query<{ operation: string; conclusion: string | null }>(
      `SELECT operation,conclusion FROM delivery_actions WHERE org_id=$1 AND project_id=$2 AND completed_at >= $3 AND completed_at <= $4
       AND environment=$5 AND status='completed' ORDER BY completed_at LIMIT 10001`, [...params, environment]),
    pool.query<HealthMetric>(
      `SELECT h.service,h.status,h.observed_at FROM operational_health_evidence h JOIN release_evidence r ON r.id=h.release_id
       AND r.org_id=h.org_id AND r.project_id=h.project_id
       WHERE h.org_id=$1 AND h.project_id=$2 AND h.observed_at >= $3 AND h.observed_at <= $4 AND r.environment=$5
       ORDER BY h.observed_at LIMIT 10001`, [...params, environment]),
    pool.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM delivery_actions WHERE org_id=$1 AND project_id=$2 AND status='completed'
       AND completed_at IS NULL AND created_at <= $4 AND updated_at >= $3 AND environment=$5`, [...params, environment]),
  ]);
  if (runs.rows.length > 20000 || deployments.rows.length > 10000 || health.rows.length > 10000) {
    throw new AppError(422, "Analytics window exceeds the evidence limit; select fewer days");
  }
  const prices = parsePrices();
  let cost = 0;
  let unpriced = 0;
  const byModel = new Map<string, { model: string; runs: number; merged: number; failed: number; input_tokens: number; output_tokens: number; estimated_cost_usd: number | null }>();
  for (const run of runs.rows) {
    const model = run.model_id ?? "unknown";
    const input = Number(run.input_tokens), output = Number(run.output_tokens);
    const estimate = input + output === 0 ? 0 : estimateCost(priceFor(prices, model), input, output);
    if (estimate === null) unpriced++; else cost += estimate;
    const group = byModel.get(model) ?? { model, runs: 0, merged: 0, failed: 0, input_tokens: 0, output_tokens: 0, estimated_cost_usd: 0 };
    group.runs++; group.merged += Number(run.status === "merged"); group.failed += Number(run.status === "failed");
    group.input_tokens += input; group.output_tokens += output;
    group.estimated_cost_usd = group.estimated_cost_usd === null || estimate === null ? null : group.estimated_cost_usd + estimate;
    byModel.set(model, group);
  }
  const merged = runs.rows.filter((run) => run.status === "merged");
  const leadTimes = merged.filter((run) => run.merged_at && run.merged_at >= run.created_at && run.merged_at <= until)
    .map((run) => (run.merged_at!.getTime() - run.created_at.getTime()) / 1000);
  const deploys = deployments.rows.filter((deployment) => deployment.operation === "deploy");
  const failures = deploys.filter((deployment) => ["failure", "timed_out", "startup_failure"].includes(deployment.conclusion ?? "")).length;
  const successful = deploys.filter((deployment) => deployment.conclusion === "success").length;
  const classified = failures + successful;
  const recovery = recoveryDurations(health.rows);
  const totalCost = unpriced ? null : Number(cost.toFixed(4));
  return {
    days, environment, since: since.toISOString(), until: until.toISOString(),
    runs: runs.rows.length, merged_runs: merged.length,
    merge_rate: runs.rows.length ? merged.length / runs.rows.length : null,
    request_to_observed_merge_seconds: mean(leadTimes), lead_time_samples: leadTimes.length,
    successful_deployments: successful, failed_deployments: failures,
    deployment_frequency_per_day: successful / days,
    workflow_failure_rate: classified ? failures / classified : null,
    unclassified_deployments: deploys.length - classified,
    rollbacks: deployments.rows.filter((deployment) => deployment.operation === "rollback" && deployment.conclusion === "success").length,
    reported_recovery_seconds: mean(recovery.recovered), recovery_samples: recovery.recovered.length, unresolved_reported_incidents: recovery.unresolved,
    estimated_run_cost_usd: totalCost, priced_cost_usd: Number(cost.toFixed(4)), unpriced_runs: unpriced,
    spend_per_merged_fix_usd: totalCost !== null && merged.length ? Number((totalCost / merged.length).toFixed(4)) : null,
    legacy_deliveries_without_completion_time: legacy.rows[0].count,
    by_model: [...byModel.values()],
    methodology: [
      "Run and model metrics use runs created within the selected window, across all environments; no estimated time-saved figure is invented.",
      "Lead time is request creation to observed merge receipt, not commit-to-production DORA lead time. Missing historical merge timestamps are excluded.",
      "Deployment metrics count approved repository workflows first observed completed in this environment/window. A workflow success is not independent proof of production health.",
      "Failure rate includes success, failure, timed_out and startup_failure deployment conclusions only; cancelled/skipped outcomes are unclassified.",
      "Recovery pairs the first reported degradation with the next healthy observation for the same service/environment within this window. Repeated bad observations count once; pre-window and unresolved incidents have no recovery sample.",
      "Health observations are operator-reported and release-linked. Manual release records are not counted as provider deployments.",
      "Costs use current configured per-model token prices, not invoices. Missing prices yield null totals. Spend per merged fix allocates all cohort run spend, including failures, across merged outcomes.",
    ],
  };
}
