import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { authenticate, requireApprover } from "../auth.js";
import { pool, inTransaction } from "../db.js";
import { openEventSubscription, publishEvent, replayEvents } from "../events.js";
import { runStatuses, type RunRecord } from "../models.js";

const uuid = z.string().uuid();
const listQuery = z.object({
  project_id: z.string().uuid().optional(),
  run_status: z.enum(runStatuses).optional(),
  limit: z.coerce.number().int().min(1).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
const createRunSchema = z.object({
  project_id: z.string().uuid(),
  prompt: z.string().min(10).max(20_000),
  base_branch: z.string().nullable().optional(),
  title: z.string().max(300).nullable().optional(),
});
const approvalSchema = z.object({
  decision: z.enum(["approved", "rejected"]),
  analysis_hash: z.string().length(64),
  approved_finding_ids: z.array(z.string().uuid()).default([]),
  comment: z.string().max(5_000).nullable().optional(),
});

function currentUser(request: FastifyRequest) {
  if (!request.user) throw new Error("Authentication hook did not set a user");
  return request.user;
}

async function ownedRun(runId: string, orgId: string, withFindings = false): Promise<RunRecord | null> {
  const result = await pool.query<RunRecord>(
    `SELECT r.* FROM runs r
     JOIN projects p ON p.id = r.project_id
     WHERE r.id = $1 AND p.org_id = $2`,
    [runId, orgId],
  );
  const run = result.rows[0];
  if (!run) return null;
  if (withFindings) {
    const findings = await pool.query(
      `SELECT id, ordinal, file_path, symbol, line_start, line_end, change_type, rationale,
              proposed_change, diff_sketch, blast_radius, tests_affected, risk, confidence, is_approved
       FROM findings WHERE run_id = $1 ORDER BY ordinal`,
      [runId],
    );
    run.findings = findings.rows;
  }
  return run;
}

function runSummary(run: RunRecord) {
  const { id, project_id, title, status, intake_kind, analysis_risk, head_branch, pr_url, created_at, finished_at } = run;
  return { id, project_id, title, status, intake_kind, analysis_risk, head_branch, pr_url, created_at, finished_at };
}

function runDetail(run: RunRecord) {
  return {
    ...runSummary(run),
    intake_payload: run.intake_payload,
    base_branch: run.base_branch,
    head_sha: run.head_sha,
    pr_number: run.pr_number,
    analysis_summary: run.analysis_summary,
    analysis_confidence: run.analysis_confidence,
    analysis_hash: run.analysis_hash,
    error_message: run.error_message,
    tokens_used: Number(run.tokens_used),
    started_at: run.started_at,
    findings: run.findings ?? [],
  };
}

export async function runRoutes(app: FastifyInstance): Promise<void> {
  app.get("/runs", { preHandler: authenticate }, async (request, reply) => {
    const parsed = listQuery.safeParse(request.query);
    if (!parsed.success) return reply.code(422).send({ detail: "Invalid run filters." });
    const current = currentUser(request);
    const { project_id, run_status, limit, offset } = parsed.data;
    const conditions = ["p.org_id = $1"];
    const values: unknown[] = [current.org_id];
    if (project_id) {
      values.push(project_id);
      conditions.push(`r.project_id = $${values.length}`);
    }
    if (run_status) {
      values.push(run_status);
      conditions.push(`r.status = $${values.length}`);
    }
    const filter = conditions.join(" AND ");
    const [count, rows] = await Promise.all([
      pool.query<{ total: string }>(
        `SELECT count(*)::text AS total FROM runs r JOIN projects p ON p.id = r.project_id WHERE ${filter}`,
        values,
      ),
      pool.query<RunRecord>(
        `SELECT r.* FROM runs r JOIN projects p ON p.id = r.project_id
         WHERE ${filter} ORDER BY r.created_at DESC LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
        [...values, Math.min(limit, 200), offset],
      ),
    ]);
    return {
      items: rows.rows.map(runSummary),
      total: Number(count.rows[0]?.total ?? 0),
      limit,
      offset,
    };
  });

  app.post("/runs", { preHandler: authenticate }, async (request, reply) => {
    const parsed = createRunSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(422).send({ detail: parsed.error.issues });
    const current = currentUser(request);
    const input = parsed.data;
    const projectResult = await pool.query<{
      id: string;
      name: string;
      repo_owner: string;
      repo_name: string;
      default_base_branch: string;
      branch_template: string;
      github_installation_id: number | null;
    }>(
      `SELECT id, name, repo_owner, repo_name, default_base_branch, branch_template, github_installation_id
       FROM projects WHERE id = $1 AND org_id = $2 AND is_active = true`,
      [input.project_id, current.org_id],
    );
    const project = projectResult.rows[0];
    if (!project) return reply.code(404).send({ detail: "Project not found or inactive" });
    const title = input.title || input.prompt.trim().split(/\r?\n/)[0]?.slice(0, 300) || "Untitled run";
    const result = await pool.query<RunRecord>(
      `INSERT INTO runs (id, project_id, created_by_id, status, intake_kind, intake_payload, title, base_branch)
       VALUES ($1, $2, $3, 'queued', 'prompt', $4, $5, $6)
       RETURNING *`,
      [
        randomUUID(), project.id, current.id, JSON.stringify({ prompt: input.prompt }),
        title, input.base_branch || project.default_base_branch,
      ],
    );
    const run = result.rows[0];
    await publishEvent(run.id, "intake", "Run queued.", { data: { title } });
    await pool.query(
      "INSERT INTO audit_log(org_id, run_id, actor, action, detail) VALUES ($1, $2, $3, 'run.create', $4)",
      [current.org_id, run.id, current.email, JSON.stringify({ project: `${project.repo_owner}/${project.repo_name}` })],
    );
    run.findings = [];
    return reply.code(201).send(runDetail(run));
  });

  app.get<{ Params: { run_id: string } }>("/runs/:run_id", { preHandler: authenticate }, async (request, reply) => {
    const parsed = uuid.safeParse(request.params.run_id);
    if (!parsed.success) return reply.code(422).send({ detail: "Invalid run id." });
    const run = await ownedRun(parsed.data, currentUser(request).org_id, true);
    if (!run) return reply.code(404).send({ detail: "Run not found" });
    return runDetail(run);
  });

  app.post<{ Params: { run_id: string } }>("/runs/:run_id/approval", { preHandler: requireApprover }, async (request, reply) => {
    const parsedId = uuid.safeParse(request.params.run_id);
    const parsedBody = approvalSchema.safeParse(request.body);
    if (!parsedId.success) return reply.code(422).send({ detail: "Invalid run id." });
    if (!parsedBody.success) return reply.code(422).send({ detail: parsedBody.error.issues });
    const current = currentUser(request);
    const input = parsedBody.data;
    const outcome = await inTransaction(async (client) => {
      const selected = await client.query<RunRecord>(
        `SELECT r.* FROM runs r JOIN projects p ON p.id = r.project_id
         WHERE r.id = $1 AND p.org_id = $2 FOR UPDATE OF r`,
        [parsedId.data, current.org_id],
      );
      const run = selected.rows[0];
      if (!run) return { error: "not_found" as const };
      if (run.status !== "awaiting_approval") return { error: "wrong_status" as const, status: run.status };
      if (!run.analysis_hash || input.analysis_hash !== run.analysis_hash) return { error: "hash_mismatch" as const };

      const findingsResult = await client.query<{ id: string }>(
        "SELECT id FROM findings WHERE run_id = $1",
        [run.id],
      );
      const knownIds = new Set(findingsResult.rows.map(({ id }) => id));
      const approved = input.decision === "approved" ? new Set(input.approved_finding_ids) : new Set<string>();
      if (input.decision === "approved") {
        const unknown = [...approved].filter((id) => !knownIds.has(id));
        if (unknown.length) return { error: "unknown_findings" as const, ids: unknown };
        if (!approved.size) return { error: "empty_approval" as const };
      }

      await client.query(
        "UPDATE findings SET is_approved = (id = ANY($2::uuid[])) WHERE run_id = $1",
        [run.id, [...approved]],
      );
      const nextStatus = input.decision === "rejected" ? "rejected" : "implementing";
      const finishedAt = input.decision === "rejected" ? new Date() : null;
      await client.query("UPDATE runs SET status = $2, finished_at = $3 WHERE id = $1", [run.id, nextStatus, finishedAt]);
      const approvalResult = await client.query(
        `INSERT INTO approvals (run_id, decided_by_id, decided_by_email, decision, comment, approved_finding_ids, analysis_hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, run_id, decided_by_email, decision, comment, approved_finding_ids, analysis_hash, created_at`,
        [run.id, current.id, current.email, input.decision, input.comment ?? null, JSON.stringify([...approved].sort()), input.analysis_hash],
      );
      await client.query(
        "INSERT INTO audit_log(org_id, run_id, actor, action, detail) VALUES ($1, $2, $3, $4, $5)",
        [
          current.org_id, run.id, current.email, `run.${input.decision}`,
          JSON.stringify({ analysis_hash: input.analysis_hash, approved: approved.size, total: knownIds.size }),
        ],
      );
      return {
        approval: approvalResult.rows[0],
        event: input.decision === "rejected"
          ? "Rejected — no changes will be made."
          : `Approved ${approved.size} of ${knownIds.size} findings.`,
        status: nextStatus,
      };
    });

    if ("error" in outcome) {
      if (outcome.error === "not_found") return reply.code(404).send({ detail: "Run not found" });
      if (outcome.error === "wrong_status") return reply.code(409).send({ detail: `Run is ${outcome.status}, not awaiting approval.` });
      if (outcome.error === "hash_mismatch") return reply.code(409).send({ detail: "Analysis has changed since it was displayed. Reload and review again." });
      if (outcome.error === "unknown_findings") return reply.code(400).send({ detail: `Unknown finding ids: ${outcome.ids.sort().join(", ")}` });
      return reply.code(400).send({ detail: "Approve at least one finding, or reject the run." });
    }
    await publishEvent(parsedId.data, "human_gate", outcome.event, {
      data: { decision: input.decision, by: current.email },
    });
    return outcome.approval;
  });

  app.post<{ Params: { run_id: string } }>("/runs/:run_id/cancel", { preHandler: authenticate }, async (request, reply) => {
    const parsed = uuid.safeParse(request.params.run_id);
    if (!parsed.success) return reply.code(422).send({ detail: "Invalid run id." });
    const current = currentUser(request);
    const result = await pool.query<RunRecord>(
      `SELECT r.* FROM runs r JOIN projects p ON p.id = r.project_id
       WHERE r.id = $1 AND p.org_id = $2`,
      [parsed.data, current.org_id],
    );
    const run = result.rows[0];
    if (!run) return reply.code(404).send({ detail: "Run not found" });
    if (["rejected", "succeeded", "failed", "cancelled"].includes(run.status)) {
      return reply.code(409).send({ detail: `Run already finished (${run.status}).` });
    }
    const updated = await pool.query<RunRecord>(
      "UPDATE runs SET status = 'cancelled', finished_at = now() WHERE id = $1 RETURNING *",
      [run.id],
    );
    await publishEvent(run.id, "control", `Cancelled by ${current.email}.`, { level: "warning" });
    await pool.query(
      "INSERT INTO audit_log(org_id, run_id, actor, action) VALUES ($1, $2, $3, 'run.cancel')",
      [current.org_id, run.id, current.email],
    );
    return runSummary(updated.rows[0]);
  });

  app.get<{ Params: { run_id: string }; Querystring: { after_seq?: number } }>(
    "/runs/:run_id/events",
    { preHandler: authenticate },
    async (request, reply) => {
      const parsed = uuid.safeParse(request.params.run_id);
      const afterSeq = z.coerce.number().int().min(0).default(0).safeParse(request.query.after_seq);
      if (!parsed.success || !afterSeq.success) return reply.code(422).send({ detail: "Invalid event query." });
      if (!await ownedRun(parsed.data, currentUser(request).org_id)) {
        return reply.code(404).send({ detail: "Run not found" });
      }
      return replayEvents(pool, parsed.data, afterSeq.data);
    },
  );

  app.get<{ Params: { run_id: string }; Querystring: { after_seq?: number } }>(
    "/runs/:run_id/stream",
    { preHandler: authenticate },
    async (request, reply) => {
      const parsed = uuid.safeParse(request.params.run_id);
      const afterSeq = z.coerce.number().int().min(0).default(0).safeParse(request.query.after_seq);
      if (!parsed.success || !afterSeq.success) return reply.code(422).send({ detail: "Invalid event query." });
      if (!await ownedRun(parsed.data, currentUser(request).org_id)) {
        return reply.code(404).send({ detail: "Run not found" });
      }
      const runId = parsed.data;
      const startSequence = afterSeq.data;
      reply.hijack();
      reply.raw.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });
      const requestRef = request;
      const stream = Readable.from((async function* () {
        let lastSeq = startSequence;
        const subscription = await openEventSubscription(runId);
        const iterator = subscription.events[Symbol.asyncIterator]();
        try {
          for (const event of await replayEvents(pool, runId, startSequence)) {
            lastSeq = event.seq;
            yield sse({
              seq: event.seq,
              node: event.node,
              level: event.level,
              message: event.message,
              data: event.data,
            });
          }
          let nextEvent = iterator.next();
          while (!requestRef.raw.destroyed) {
            let timer: NodeJS.Timeout | undefined;
            const result = await Promise.race([
              nextEvent.then((value) => ({ kind: "event" as const, value })),
              new Promise<{ kind: "heartbeat" }>((resolve) => {
                timer = setTimeout(() => resolve({ kind: "heartbeat" }), 20_000);
              }),
            ]);
            if (timer) clearTimeout(timer);
            if (requestRef.raw.destroyed) break;
            if (result.kind === "heartbeat") {
              yield ": keepalive\n\n";
              continue;
            }
            if (result.value.done) break;
            const payload = result.value.value;
            nextEvent = iterator.next();
            const seq = Number(payload.seq ?? 0);
            if (seq <= lastSeq) continue;
            lastSeq = seq;
            yield sse(payload);
          }
        } finally {
          await subscription.close();
          await iterator.return?.();
        }
      })());
      stream.on("error", (error) => {
        request.log.error({ err: error }, "SSE stream failed");
        reply.raw.destroy(error);
      });
      stream.pipe(reply.raw);
    },
  );
}

function sse(payload: Record<string, unknown>): string {
  const sequence = payload.seq;
  const prefix = sequence === undefined ? "" : `id: ${sequence}\n`;
  return `${prefix}data: ${JSON.stringify(payload)}\n\n`;
}
