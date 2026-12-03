import { createHash } from "node:crypto";
import { audit } from "../audit.js";
import { settings } from "../config.js";
import { inTransaction, pool } from "../db.js";
import { badRequest, conflict, notFound } from "../errors.js";
import { captureReviewDiff, type ReviewDiff } from "../runs/review.js";
import { redactValue, safeText } from "./redact.js";

const MAX_ARTIFACT = 2 * 1024 * 1024;
const MAX_TOTAL = 10 * 1024 * 1024;
const MAX_ARTIFACTS = 100;
const MAX_EVENTS = 5000;
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const shaPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const retention = () => settings.RETENTION_RUN_EVENTS_DAYS;

export interface ArtifactInput {
  commit_sha: string;
  kind: "screenshot" | "browser_report";
  name: string;
  mime_type: "image/png" | "application/json";
  data: Buffer;
}

/** Call from the scheduled retention sweep as well as on evidence access. */
export async function purgeExpiredArtifacts(): Promise<number> {
  const result = await pool.query("DELETE FROM execution_artifacts WHERE created_at < now() - make_interval(days => $1)", [retention()]);
  return result.rowCount ?? 0;
}

export async function storeArtifact(runId: string, input: ArtifactInput): Promise<{ id: string }> {
  const sha = typeof input.commit_sha === "string" ? input.commit_sha.toLowerCase() : "";
  if (!shaPattern.test(sha)) throw badRequest("Invalid commit SHA");
  if (typeof input.name !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/.test(input.name) || input.name.includes("..")) throw badRequest("Invalid artifact name");
  if (!Buffer.isBuffer(input.data) || !input.data.length || input.data.length > MAX_ARTIFACT) throw badRequest("Artifact must be between 1 byte and 2 MiB");
  let content: Buffer;
  if (input.kind === "screenshot" && input.mime_type === "image/png") {
    if (input.data.length < pngSignature.length || !input.data.subarray(0, pngSignature.length).equals(pngSignature)) throw badRequest("Invalid PNG signature");
    content = input.data;
  } else if (input.kind === "browser_report" && input.mime_type === "application/json") {
    try {
      const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(input.data));
      if (!parsed || typeof parsed !== "object") throw new Error("Report must be a JSON object or array");
      const state = { truncated: false, maxString: MAX_ARTIFACT };
      const redacted = redactValue(parsed, 0, state);
      if (state.truncated) throw new Error("Report is too complex");
      content = Buffer.from(JSON.stringify(redacted), "utf8");
    } catch { throw badRequest("Invalid JSON report"); }
  } else throw badRequest("Artifact kind and MIME type do not match");
  if (content.length > MAX_ARTIFACT) throw badRequest("Redacted artifact exceeds 2 MiB");
  const hash = createHash("sha256").update(content).digest("hex");
  await purgeExpiredArtifacts();
  return inTransaction(async (db) => {
    const result = await db.query<{ org_id: string; commit_sha: string | null }>("SELECT org_id, commit_sha FROM agent_runs WHERE id = $1 FOR UPDATE", [runId]);
    const run = result.rows[0];
    if (!run) throw notFound("Run not found");
    if (!run.commit_sha || run.commit_sha.toLowerCase() !== sha) throw conflict("Artifact commit does not match run commit");
    const existing = await db.query<{ id: string }>(
      "SELECT id FROM execution_artifacts WHERE run_id=$1 AND commit_sha=$2 AND kind=$3 AND name=$4 AND content_hash=$5",
      [runId, sha, input.kind, input.name, hash]);
    if (existing.rows[0]) return existing.rows[0];
    const usage = await db.query<{ bytes: string; count: string }>("SELECT COALESCE(sum(octet_length(content)),0) AS bytes, count(*) AS count FROM execution_artifacts WHERE run_id=$1", [runId]);
    if (Number(usage.rows[0].bytes) + content.length > MAX_TOTAL || Number(usage.rows[0].count) >= MAX_ARTIFACTS) throw conflict("Run artifact storage limit exceeded");
    const inserted = await db.query<{ id: string }>(
      `INSERT INTO execution_artifacts(run_id,org_id,commit_sha,kind,name,mime_type,content,content_hash)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [runId, run.org_id, sha, input.kind, input.name, input.mime_type, content, hash]);
    await audit(run.org_id, "system", "evidence.artifact_stored", { run_id: runId, artifact_id: inserted.rows[0].id, kind: input.kind, commit_sha: sha }, db);
    return inserted.rows[0];
  });
}

export async function getEvidence(orgId: string, runId: string) {
  await purgeExpiredArtifacts();
  const runs = await pool.query<{
    id: string; commit_sha: string | null; status: string; created_at: Date; started_at: Date | null; finished_at: Date | null;
    check_results: unknown; changed_files: unknown; review_diff: ReviewDiff | null; fix_patch: string | null; expired: boolean;
  }>(`SELECT id, commit_sha, status, created_at, started_at, finished_at, check_results, changed_files, review_diff, fix_patch,
      created_at < now() - make_interval(days => $3) AS expired
      FROM agent_runs WHERE id=$1 AND org_id=$2`, [runId, orgId, retention()]);
  const run = runs.rows[0];
  if (!run) throw notFound("Run not found");
  const sourceSha = run.commit_sha && shaPattern.test(run.commit_sha.toLowerCase()) ? run.commit_sha.toLowerCase() : null;
  const review = run.expired ? null : run.review_diff ?? (run.fix_patch ? captureReviewDiff(run.fix_patch) : null);
  const [events, artifacts] = await Promise.all([
    pool.query<{ id: string; step: string; level: string; message: string; data: unknown; data_truncated: boolean; message_truncated: boolean; created_at: Date }>(
      `SELECT id,step,level,left(message,4000) AS message,
       length(message) > 4000 AS message_truncated,
       CASE WHEN pg_column_size(data) <= 8192 THEN data ELSE NULL END AS data,
       COALESCE(pg_column_size(data) > 8192,false) AS data_truncated, created_at FROM run_events
       WHERE run_id=$1 AND created_at >= now()-make_interval(days => $2)
       ORDER BY created_at,id LIMIT $3`, [runId, retention(), MAX_EVENTS + 1]),
    pool.query<{ id: string; kind: string; name: string; mime_type: string; bytes: number; content_hash: string; commit_sha: string; created_at: Date }>(
      `SELECT id,kind,name,mime_type,octet_length(content) AS bytes,content_hash,commit_sha,created_at
       FROM execution_artifacts WHERE run_id=$1 AND org_id=$2 AND commit_sha=lower($3)
       AND created_at >= now()-make_interval(days => $4) ORDER BY created_at,id LIMIT 100`,
      [runId, orgId, sourceSha, retention()]),
  ]);
  const checks = Array.isArray(run.check_results) ? run.check_results : [];
  const files = Array.isArray(run.changed_files) ? run.changed_files : [];
  const state = { truncated: false };
  const redactedEvents = events.rows.slice(0, MAX_EVENTS).map((event) => ({ id: event.id, step: safeText(event.step, 40), level: safeText(event.level, 10), message: safeText(event.message),
    data: redactValue(event.data, 0, state), data_truncated: event.data_truncated || event.message_truncated, created_at: event.created_at.toISOString() }));
  const redactedChecks = redactValue(checks.slice(0, 100), 0, state);
  const redactedFiles = redactValue(files.slice(0, 100), 0, state);
  const diffFiles = redactValue(review?.files.map(({ path, previous_path, binary }) => ({ path, previous_path, binary })) ?? [], 0, state);
  return {
    version: 1, run_id: runId, source_sha: sourceSha, status: safeText(run.status, 50),
    created_at: run.created_at.toISOString(), started_at: run.started_at?.toISOString() ?? null, finished_at: run.finished_at?.toISOString() ?? null,
    provenance: { events: "run_events", checks: "agent_runs.check_results", diff: "run review snapshot", artifacts: "execution_artifacts", retention_days: retention(), generated_at: new Date().toISOString() },
    expired: run.expired, truncated: state.truncated || events.rows.length > MAX_EVENTS || checks.length > 100 || files.length > 100 || events.rows.some((event) => event.data_truncated || event.message_truncated),
    events: redactedEvents,
    checks: redactedChecks,
    diff: { available: review !== null, truncated: review?.truncated ?? false, files: diffFiles, changed_files: redactedFiles },
    artifacts: artifacts.rows.map((artifact) => ({ ...artifact, name: safeText(artifact.name, 120), created_at: artifact.created_at.toISOString() })),
  };
}

export async function downloadArtifact(orgId: string, runId: string, artifactId: string) {
  await purgeExpiredArtifacts();
  const result = await pool.query<{ name: string; mime_type: string; content: Buffer }>(
    `SELECT a.name,a.mime_type,a.content FROM execution_artifacts a
     JOIN agent_runs r ON r.id=a.run_id AND r.org_id=a.org_id
     WHERE a.id=$1 AND a.run_id=$2 AND r.org_id=$3 AND a.commit_sha=lower(r.commit_sha)
     AND a.created_at >= now()-make_interval(days => $4)`, [artifactId, runId, orgId, retention()]);
  const artifact = result.rows[0];
  if (!artifact) throw notFound("Artifact not found or expired");
  if (artifact.mime_type === "application/json") {
    try { artifact.content = Buffer.from(JSON.stringify(redactValue(JSON.parse(artifact.content.toString("utf8")), 0, { truncated: false, maxString: MAX_ARTIFACT }))); }
    catch { throw notFound("Artifact unavailable"); }
  }
  return artifact;
}
