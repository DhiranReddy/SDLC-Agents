import { randomUUID } from "node:crypto";
import { computeAnalysisHash } from "./analysis.js";
import { pool } from "./db.js";
import { closeRedis, publishEvent } from "./events.js";
import type { AnalysisFinding } from "./analysis.js";

const prompt = "Payment charges fail permanently on transient Stripe 5xx responses. Add bounded exponential-backoff retries to the Stripe client and surface a retryable checkout error.";

try {
  const client = await pool.connect();
  let runId: string | null = null;
  try {
    await client.query("BEGIN");
    const orgResult = await client.query<{ id: string }>(
      `INSERT INTO orgs(name, slug) VALUES ('Demo Org', 'demo')
       ON CONFLICT (slug) DO UPDATE SET slug = EXCLUDED.slug RETURNING id`,
    );
    const orgId = orgResult.rows[0].id;
    const ownerResult = await client.query<{ id: string }>(
      `INSERT INTO users(org_id, email, name, role)
       VALUES ($1, 'dev@example.com', 'Dev User', 'owner')
       ON CONFLICT (org_id, email) DO UPDATE SET email = EXCLUDED.email RETURNING id`,
      [orgId],
    );
    await client.query(
      `INSERT INTO users(org_id, email, name, role)
       VALUES ($1, 'viewer@example.com', 'Read Only', 'member')
       ON CONFLICT (org_id, email) DO NOTHING`,
      [orgId],
    );
    const projectResult = await client.query<{ id: string }>(
      `INSERT INTO projects(
         org_id, name, repo_owner, repo_name, default_base_branch, branch_template, repo_profile
       )
       VALUES ($1, 'Payments Service', 'demo-org', 'payments-service', 'main',
         'feat/{{run_id}}-{{slug}}', $2)
       ON CONFLICT (org_id, repo_owner, repo_name) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`,
      [orgId, JSON.stringify({
        languages: ["java"],
        build_system: "maven",
        test_command: "mvn -q test",
      })],
    );
    const projectId = projectResult.rows[0].id;
    const priorRun = await client.query<{ id: string }>(
      "SELECT id FROM runs WHERE project_id = $1 LIMIT 1",
      [projectId],
    );
    if (priorRun.rows.length) {
      console.info(`Demo run already exists (${priorRun.rows[0].id}); nothing else to do.`);
      await client.query("COMMIT");
    } else {
      runId = randomUUID();
      const summary = "StripeClient.charge treats every non-2xx response as terminal. Add bounded backoff for retryable 429 and 5xx responses and expose a retryable checkout error.";
      const findings: Omit<AnalysisFinding, "ordinal">[] = [
        {
          file_path: "src/main/java/com/demo/payments/StripeClient.java",
          symbol: { kind: "method", class: "StripeClient", name: "charge" },
          line_start: 142,
          line_end: 178,
          change_type: "modify",
          rationale: "charge() currently treats transient service failures as permanent payment errors.",
          proposed_change: "Retry 429 and 5xx responses with bounded exponential backoff and jitter; preserve non-retryable failures.",
          diff_sketch: null,
          blast_radius: ["src/main/java/com/demo/api/CheckoutController.java:88"],
          tests_affected: ["StripeClientTest#chargeRetriesOnServerError"],
          risk: "medium",
          confidence: "high",
        },
        {
          file_path: "src/main/java/com/demo/payments/RetryablePaymentException.java",
          symbol: { kind: "class", name: "RetryablePaymentException" },
          line_start: null,
          line_end: null,
          change_type: "add",
          rationale: "Callers need to distinguish a transient failure from a declined payment.",
          proposed_change: "Add a typed exception carrying retry attempt and last response status.",
          diff_sketch: null,
          blast_radius: [],
          tests_affected: [],
          risk: "low",
          confidence: "high",
        },
        {
          file_path: "src/main/java/com/demo/api/CheckoutController.java",
          symbol: { kind: "method", class: "CheckoutController", name: "submit" },
          line_start: 80,
          line_end: 104,
          change_type: "modify",
          rationale: "The controller currently maps every payment exception to a terminal response.",
          proposed_change: "Map retryable failures to HTTP 503 with a Retry-After header.",
          diff_sketch: null,
          blast_radius: ["src/test/java/com/demo/api/CheckoutControllerTest.java"],
          tests_affected: ["CheckoutControllerTest#submitReturns503WhenRetryable"],
          risk: "low",
          confidence: "medium",
        },
      ];
      const fullFindings = findings.map((finding, index) => ({ ...finding, ordinal: index + 1 }));
      const runForHash = {
        analysis_summary: summary,
        analysis_confidence: "high" as const,
        analysis_risk: "medium" as const,
      };
      const analysisHash = computeAnalysisHash(runForHash, fullFindings);
      await client.query(
        `INSERT INTO runs(
           id, project_id, created_by_id, status, intake_kind, intake_payload, title,
           base_branch, analysis_summary, analysis_confidence, analysis_risk, analysis_hash
         )
         VALUES ($1, $2, $3, 'awaiting_approval', 'prompt', $4, $5, 'main', $6, 'high', 'medium', $7)`,
        [
          runId, projectId, ownerResult.rows[0].id, JSON.stringify({ prompt }),
          "Add retry with backoff to the Stripe payment client", summary, analysisHash,
        ],
      );
      for (const [index, finding] of fullFindings.entries()) {
        await client.query(
          `INSERT INTO findings(
             run_id, ordinal, file_path, symbol, line_start, line_end, change_type, rationale,
             proposed_change, diff_sketch, blast_radius, tests_affected, risk, confidence
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
          [
            runId, index + 1, finding.file_path, JSON.stringify(finding.symbol),
            finding.line_start, finding.line_end, finding.change_type, finding.rationale,
            finding.proposed_change, finding.diff_sketch, JSON.stringify(finding.blast_radius),
            JSON.stringify(finding.tests_affected), finding.risk, finding.confidence,
          ],
        );
      }
      await client.query("COMMIT");
      for (const [node, message] of [
        ["intake", "Run queued."],
        ["clone_and_index", "Cloned demo-org/payments-service at main (demo data)."],
        ["analyze", `Analysis complete — ${fullFindings.length} findings.`],
        ["human_gate", "Awaiting human approval."],
      ]) {
        await publishEvent(runId, node, message);
      }
      console.info(`Created demo run ${runId} (awaiting approval).`);
      console.info(`Analysis hash: ${analysisHash}`);
    }
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
} finally {
  await closeRedis();
  await pool.end();
}
