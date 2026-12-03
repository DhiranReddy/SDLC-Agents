import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import { after, before, test } from "node:test";
import { settings } from "../../src/config.js";
import { pool } from "../../src/db.js";
import { runMaintenance } from "../../src/maintenance/retention.js";
import { createLogger } from "../../src/observability/logger.js";
import { Writable } from "node:stream";
import { LocalDiskStorage, setStorage } from "../../src/storage/index.js";

const tag = randomUUID().slice(0, 8);
const dir = path.resolve("data", `test-retention-${tag}`);
const disk = new LocalDiskStorage(dir);
const ids: Record<string, string> = {};
let org: string;
let user: string;

const one = async (sql: string, params: unknown[]) => (await pool.query<{ id: string }>(sql, params)).rows[0].id;
const exists = async (table: string, column: string, value: string) =>
  ((await pool.query(`SELECT 1 FROM ${table} WHERE ${column} = $1`, [value])).rowCount ?? 0) > 0;

before(async () => {
  setStorage(disk);
  org = await one("INSERT INTO orgs (name) VALUES ($1) RETURNING id", [`Retention test ${tag}`]);
  user = await one(
    "INSERT INTO users (org_id, email, name, role, password_hash) VALUES ($1, $2, 'R', 'developer', 'test') RETURNING id",
    [org, `retention-${tag}@retention-test.example`],
  );
  const token = (name: string, expires: string, used: string | null) => pool.query(
    `INSERT INTO email_tokens (token_hash, user_id, purpose, expires_at, used_at) VALUES ($1, $2, 'verify_email', now() + $3::interval, now() + $4::interval)`,
    [`${name}-${tag}`.padEnd(64, "0"), user, expires, used],
  );
  await token("expired", "-1 hour", null);
  await token("used", "1 hour", "-1 minute");
  await token("valid", "1 hour", null);

  const authSession = (name: string, expires: string) => one(
    `INSERT INTO auth_sessions (user_id, refresh_token_hash, expires_at, absolute_expires_at) VALUES ($1, $2, now() + $3::interval, now() + interval '30 days') RETURNING id`,
    [user, `${name}-${tag}`.padEnd(64, "0"), expires],
  );
  ids.expiredSession = await authSession("sx", "-1 hour");
  ids.liveSession = await authSession("sl", "1 day");

  await pool.query("INSERT INTO rate_limits (key, count, reset_at) VALUES ($1, 1, now() - interval '1 minute'), ($2, 1, now() + interval '1 hour')",
    [`stale-${tag}`, `fresh-${tag}`]);

  const chat = await one("INSERT INTO chat_sessions (org_id, user_id) VALUES ($1, $2) RETURNING id", [org, user]);
  const message = await one("INSERT INTO chat_messages (session_id, role, content) VALUES ($1, 'user', 'hi') RETURNING id", [chat]);
  ids.oldBlobKey = `chat/${chat}/old-unsent`;
  await disk.put(ids.oldBlobKey, Buffer.from("abandoned"), "text/plain");
  const attachment = (age: string, messageId: string | null, key: string | null) => one(
    `INSERT INTO chat_attachments (session_id, message_id, file_name, mime_type, size_bytes, content, storage_key, created_at)
     VALUES ($1, $2, 'f.txt', 'text/plain', 1, $3, $4, now() - $5::interval) RETURNING id`,
    [chat, messageId, key ? null : Buffer.from("x"), key, age],
  );
  ids.oldUnsent = await attachment("2 days", null, ids.oldBlobKey);
  ids.newUnsent = await attachment("1 hour", null, null);
  ids.oldSent = await attachment("30 days", message, null);

  const project = await one("INSERT INTO projects (org_id, name, default_branch, run_config) VALUES ($1, 'R', 'main', '{}') RETURNING id", [org]);
  ids.run = await one(
    "INSERT INTO agent_runs (org_id, project_id, status, ticket_snapshot, base_branch, summary) VALUES ($1, $2, 'pr_raised', '{}', 'main', 'kept') RETURNING id",
    [org, project],
  );
  await pool.query("UPDATE agent_runs SET review_diff = '{\"files\":[],\"truncated\":false}', finished_at = now() - interval '100 days' WHERE id = $1", [ids.run]);
  const artifact = (name: string, age: number) => one(
    `INSERT INTO execution_artifacts (run_id, org_id, commit_sha, kind, name, mime_type, content, content_hash, created_at)
     VALUES ($1, $2, $3, 'browser_report', $4, 'application/json', $5, $6, now() - make_interval(days => $7)) RETURNING id`,
    [ids.run, org, "a".repeat(40), name, Buffer.from("{}"), "b".repeat(64), age],
  );
  ids.oldArtifact = await artifact("old", settings.RETENTION_RUN_EVENTS_DAYS + 1);
  ids.newArtifact = await artifact("new", 0);
  const event = (age: string) => one("INSERT INTO run_events (run_id, step, message, created_at) VALUES ($1, 'x', 'm', now() - $2::interval) RETURNING id", [ids.run, age]);
  ids.oldEvent = await event("100 days");
  ids.newEvent = await event("10 days");

  const job = (status: string, age: string) => one(
    "INSERT INTO jobs (kind, payload, status, finished_at) VALUES ($1, '{}', $2, now() - $3::interval) RETURNING id",
    [`test_retention_${tag}`, status, age],
  );
  ids.oldDone = await job("done", "30 days");
  ids.newDone = await job("done", "1 hour");
  ids.oldDead = await job("dead", "30 days");
});

after(async () => {
  await pool.query("DELETE FROM jobs WHERE kind = $1", [`test_retention_${tag}`]);
  await pool.query("DELETE FROM rate_limits WHERE key = ANY($1)", [[`stale-${tag}`, `fresh-${tag}`]]);
  await pool.query("DELETE FROM orgs WHERE id = $1", [org]);
  await pool.query("DELETE FROM storage_deletions WHERE storage_key LIKE $1", [`%${tag}%`]);
  await pool.end();
  setStorage(null);
  await rm(dir, { recursive: true, force: true });
});

test("retention purges only expired or used data and keeps run summaries and dead letters", async () => {
  const lines: Array<Record<string, unknown>> = [];
  const log = createLogger("api", new Writable({ write(chunk, _encoding, done) { lines.push(JSON.parse(String(chunk)) as Record<string, unknown>); done(); } })).child({ component: "worker" });
  log.level = "info";
  const purged = await runMaintenance(log, { runEventsDays: 90, unsentAttachmentHours: 24, doneJobsDays: 7 });
  assert.ok(purged);
  const entry = lines.find((line) => line.event === "maintenance.retention_sweep.finished");
  assert.equal(entry?.component, "worker");
  assert.equal(entry?.level, "info");
  assert.ok(typeof entry?.durationMs === "number" && entry.durationMs >= 0);
  assert.deepEqual(entry?.purged, purged);
  for (const table of ["email_tokens", "auth_sessions", "rate_limits", "chat_attachments", "run_events", "jobs"]) {
    assert.ok((purged[table] ?? 0) >= 1, `expected ${table} rows to be purged`);
  }

  const tokens = await pool.query<{ token_hash: string }>("SELECT token_hash FROM email_tokens WHERE user_id = $1", [user]);
  assert.deepEqual(tokens.rows.map((row) => row.token_hash.slice(0, 5)), ["valid"]);
  assert.equal(await exists("auth_sessions", "id", ids.expiredSession), false);
  assert.equal(await exists("auth_sessions", "id", ids.liveSession), true);
  assert.equal(await exists("rate_limits", "key", `stale-${tag}`), false);
  assert.equal(await exists("rate_limits", "key", `fresh-${tag}`), true);

  assert.equal(await exists("chat_attachments", "id", ids.oldUnsent), false);
  assert.equal(await exists("chat_attachments", "id", ids.newUnsent), true);
  assert.equal(await exists("chat_attachments", "id", ids.oldSent), true);
  assert.equal(existsSync(path.join(dir, ...ids.oldBlobKey.split("/"))), false, "the unsent attachment's blob is deleted");

  assert.equal(await exists("run_events", "id", ids.oldEvent), false);
  assert.equal(await exists("run_events", "id", ids.newEvent), true);
  assert.equal(await exists("agent_runs", "id", ids.run), true);
  assert.equal((await pool.query("SELECT review_diff FROM agent_runs WHERE id = $1", [ids.run])).rows[0].review_diff, null);
  assert.ok(purged.review_diffs >= 1);
  assert.ok(purged.execution_artifacts >= 1);
  assert.equal(await exists("execution_artifacts", "id", ids.oldArtifact), false);
  assert.equal(await exists("execution_artifacts", "id", ids.newArtifact), true);

  assert.equal(await exists("jobs", "id", ids.oldDone), false);
  assert.equal(await exists("jobs", "id", ids.newDone), true);
  assert.equal(await exists("jobs", "id", ids.oldDead), true);
});
