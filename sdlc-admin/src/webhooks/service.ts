import { createHmac, timingSafeEqual } from "node:crypto";
import { pool } from "../db.js";
import { notifyRun } from "../notifications/service.js";
import { emitRunEvent, postAssistantMessage, setRunStatus } from "../runs/events.js";

export function verifyGitHubSignature(secret: string, body: Buffer, header?: string): boolean {
  if (!header || !/^sha256=[0-9a-f]{64}$/i.test(header)) return false;
  const expected = createHmac("sha256", secret).update(body).digest();
  const supplied = Buffer.from(header.slice("sha256=".length), "hex");
  return supplied.length === expected.length && timingSafeEqual(expected, supplied);
}

/** Azure DevOps service hooks authenticate with HTTP basic auth; the password must equal the shared secret. */
export function verifyBasicSecret(secret: string, header?: string): boolean {
  const match = header ? /^Basic\s+(.+)$/i.exec(header) : null;
  if (!match) return false;
  const decoded = Buffer.from(match[1], "base64").toString("utf8");
  const password = Buffer.from(decoded.slice(decoded.indexOf(":") + 1));
  const expected = Buffer.from(secret);
  return password.length === expected.length && timingSafeEqual(password, expected);
}

/** Records a delivery id; returns false when it was already processed (exactly-once handling). */
export async function firstDelivery(
  provider: string,
  deliveryId: string,
  event: string,
  db: Pick<typeof pool, "query"> = pool,
): Promise<boolean> {
  const result = await db.query(
    "INSERT INTO webhook_events (provider, delivery_id, event) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
    [provider, deliveryId.slice(0, 200), event.slice(0, 100)],
  );
  return Boolean(result.rowCount);
}

/** Constant-time comparison for Jira's explicitly configured shared webhook secret. */
export function verifySharedSecret(expected: string, supplied?: string): boolean {
  if (!supplied) return false;
  const left = Buffer.from(expected);
  const right = Buffer.from(supplied);
  return left.length === right.length && timingSafeEqual(left, right);
}

export type PullRequestOutcome = "opened" | "merged" | "closed";

/** Updates the fix run whose ai-fix branch the pull request comes from. */
export async function applyPullRequestEvent(input: {
  repository_url: string;
  branch: string;
  outcome: PullRequestOutcome;
  pr_url: string | null;
  pr_number: number | null;
}): Promise<void> {
  const result = await pool.query<{ id: string; status: string; chat_session_id: string | null }>(
    `SELECT r.id, r.status, r.chat_session_id FROM agent_runs r JOIN repositories repo ON repo.project_id = r.project_id
     WHERE r.branch = $1 AND lower(repo.url) = lower($2) ORDER BY r.created_at DESC LIMIT 1`,
    [input.branch, input.repository_url.replace(/\.git$/i, "")],
  );
  const run = result.rows[0];
  if (!run) return;
  if (input.outcome === "opened") {
    if (run.status !== "ready_for_test") return;
    await setRunStatus(run.id, "pr_raised", { pr_url: input.pr_url, pr_number: input.pr_number });
    await emitRunEvent(run.id, "pull_request", `Pull request opened: ${input.pr_url ?? input.branch}`);
    await notifyRun(run.id, "pr_raised");
    return;
  }
  if (!["ready_for_test", "pr_raised"].includes(run.status)) return;
  const status = input.outcome === "merged" ? "merged" : "closed";
  await setRunStatus(run.id, status, { ...(input.pr_url ? { pr_url: input.pr_url } : {}), ...(input.pr_number ? { pr_number: input.pr_number } : {}) });
  await emitRunEvent(run.id, "pull_request", `Pull request ${status}.`);
  await postAssistantMessage(run.chat_session_id, `The pull request for \`${input.branch}\` was ${status}.`, run.id);
  await notifyRun(run.id, status === "merged" ? "pr_merged" : "pr_closed");
}
