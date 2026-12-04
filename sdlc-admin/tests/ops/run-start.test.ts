import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { seedE2E, type SeedResult } from "../../scripts/e2e-seed.js";
import { platformServer } from "../../src/agent/servers/platform.js";
import { McpToolbox } from "../../src/agent/toolbox.js";
import { pool } from "../../src/db.js";
import type { AuthenticatedUser } from "../../src/models.js";
import { cancelRun, pushPreparedRun, raisePullRequest, startFix } from "../../src/runs/service.js";
import { getProjectSummary, updateProjectSettings } from "../../src/projects.js";
import { listInbox, markInboxRead, notificationPreferences, unreadInboxCount, updateNotificationPreferences } from "../../src/notifications/service.js";
import { encryptSecret } from "../../src/secrets.js";
import { createSession } from "../../src/auth/sessions.js";
import { createChatSession, listMessages, startTurn } from "../../src/chat/service.js";
import { fetchTicket } from "../../src/tickets/service.js";

const tag = randomUUID().replaceAll("-", "");
const functionName = `test_enqueue_failure_${tag}`;
const triggerName = `test_enqueue_failure_${tag}`;
const originalFetch = globalThis.fetch;
let fixture: SeedResult;
let user: AuthenticatedUser;
const writes: string[] = [];

before(async () => {
  fixture = await seedE2E({ E2E_EMAIL: `run-start-${tag}@example.test`, E2E_PROJECT: `Run start ${tag}`, E2E_BOARDS_URL: "https://boards.test" });
  const session = await createSession(fixture.user_id, {});
  user = { id: fixture.user_id, org_id: fixture.org_id, email: fixture.email, name: null, role: "super_admin", session_id: session.session_id };
  await pool.query(
    "INSERT INTO notification_channels (org_id, kind, name, target_ciphertext, events) VALUES ($1, 'slack', 'test', $2, ARRAY['fix_started'])",
    [fixture.org_id, encryptSecret("https://example.test/hook")],
  );
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    if ((init?.method ?? "GET") !== "GET") writes.push(`${init?.method} ${url.hostname}${url.pathname}`);
    if (url.hostname === "api.github.com") return Response.json({ html_url: "https://github.com/e2e-org/e2e-repo/pull/42", number: 42 });
    if (url.hostname !== "boards.test") throw new Error(`Unexpected request: ${url.hostname}`);
    return Response.json(url.pathname.toLowerCase().endsWith("/comments")
      ? { comments: [] }
      : { id: 42, fields: { "System.TeamProject": "E2E", "System.Title": "A test ticket", "System.State": "Active" }, relations: [] });
  };
});

after(async () => {
  globalThis.fetch = originalFetch;
  await pool.query(`DROP TRIGGER IF EXISTS ${triggerName} ON jobs`);
  await pool.query(`DROP FUNCTION IF EXISTS ${functionName}()`);
  if (fixture) {
    await pool.query(
      `DELETE FROM jobs WHERE payload->>'run_id' IN (SELECT id::text FROM agent_runs WHERE org_id = $1)
       OR payload->>'notification_id' IN (SELECT n.id::text FROM notifications n JOIN notification_channels c ON c.id = n.channel_id WHERE c.org_id = $1)`,
      [fixture.org_id],
    );
    await pool.query("DELETE FROM audit_log WHERE org_id = $1", [fixture.org_id]);
    await pool.query("DELETE FROM orgs WHERE id = $1", [fixture.org_id]);
  }
  await pool.end();
});

test("test seeding refuses an implicit database or a URL changed after configuration was imported", async () => {
  const original = process.env.DATABASE_URL;
  try {
    delete process.env.DATABASE_URL;
    await assert.rejects(seedE2E(), /explicit test DATABASE_URL/);
    process.env.DATABASE_URL = "postgresql://test:test@127.0.0.1:1/must_not_connect";
    await assert.rejects(seedE2E(), /explicit test DATABASE_URL/);
  } finally {
    if (original === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = original;
  }
});

test("run, job, initial event, audit and notifications commit together", async () => {
  const failJob = async (kind: "fix_run" | "notify") => {
    await pool.query(`CREATE OR REPLACE FUNCTION ${functionName}() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.kind = '${kind}' AND (
          EXISTS (SELECT 1 FROM agent_runs WHERE id::text = NEW.payload->>'run_id' AND org_id = '${fixture.org_id}')
          OR EXISTS (SELECT 1 FROM notifications n JOIN notification_channels c ON c.id = n.channel_id
                     WHERE n.id::text = NEW.payload->>'notification_id' AND c.org_id = '${fixture.org_id}')
        ) THEN RAISE EXCEPTION 'injected enqueue failure'; END IF;
        RETURN NEW;
      END $$`);
    await pool.query(`DROP TRIGGER IF EXISTS ${triggerName} ON jobs`);
    await pool.query(`CREATE TRIGGER ${triggerName} BEFORE INSERT ON jobs FOR EACH ROW EXECUTE FUNCTION ${functionName}()`);
  };
  const input = { project_id: fixture.project_id, ticket_id: "42" };
  for (const kind of ["fix_run", "notify"] as const) {
    await failJob(kind);
    await assert.rejects(startFix(user, input), /injected enqueue failure/);
    const rows = await pool.query<{ runs: string; notifications: string; audits: string }>(
      `SELECT (SELECT count(*) FROM agent_runs WHERE org_id = $1) AS runs,
              (SELECT count(*) FROM notifications n JOIN notification_channels c ON c.id = n.channel_id WHERE c.org_id = $1) AS notifications,
              (SELECT count(*) FROM audit_log WHERE org_id = $1 AND action = 'run.start') AS audits`,
      [fixture.org_id],
    );
    assert.deepEqual(rows.rows[0], { runs: "0", notifications: "0", audits: "0" });
  }
  await pool.query(`DROP TRIGGER ${triggerName} ON jobs`);
  const started = await startFix(user, input);
  const saved = await pool.query<{ fix_jobs: string; events: string; audits: string; notification_jobs: string; inbox_items: string }>(
    `SELECT (SELECT count(*) FROM jobs WHERE kind = 'fix_run' AND payload->>'run_id' = $1) AS fix_jobs,
            (SELECT count(*) FROM run_events WHERE run_id = $1::uuid AND step = 'queued') AS events,
            (SELECT count(*) FROM audit_log WHERE org_id = $2 AND action = 'run.start') AS audits,
            (SELECT count(*) FROM jobs j JOIN notifications n ON j.payload->>'notification_id' = n.id::text
             WHERE j.kind = 'notify' AND n.run_id = $1::uuid) AS notification_jobs,
            (SELECT count(*) FROM user_notifications WHERE run_id = $1::uuid) AS inbox_items`,
    [started.run_id, fixture.org_id],
  );
  assert.deepEqual(saved.rows[0], { fix_jobs: "1", events: "1", audits: "1", notification_jobs: "1", inbox_items: "1" });
});

test("raising a pull request does not automatically write a ticket comment", async () => {
  await pool.query("UPDATE agent_runs SET status = 'failed' WHERE org_id = $1 AND status = 'queued'", [fixture.org_id]);
  const { run_id: runId } = await startFix(user, { project_id: fixture.project_id, ticket_id: "42" });
  await pool.query("UPDATE agent_runs SET status = 'ready_for_test', branch = 'ai-fix/test' WHERE id = $1", [runId]);
  writes.length = 0;
  const toolbox = await McpToolbox.connect([platformServer({ user, session_id: null })]);
  try {
    const approval = await toolbox.call("raise_pull_request", { run_id: runId });
    assert.equal(approval.is_error, false, approval.text);
    assert.match(approval.text, /No pull request has been created/);
    assert.ok(approval.text.includes(`/runs/${runId}`));
    const proposal = JSON.parse(approval.text);
    assert.equal(proposal.run_id, runId);
    assert.equal(proposal.branch, "ai-fix/test");
    assert.equal(proposal.base_branch, "main");
    assert.equal(new URL(proposal.run_url).pathname, `/runs/${runId}`);
    assert.match(proposal.note, /Create PR/);
    assert.match(proposal.note, /Create PR for me/);
    assert.deepEqual(writes, []);
  } finally {
    await toolbox.close();
  }
  for (const role of ["developer", "contributor"] as const) {
    const restricted = await McpToolbox.connect([platformServer({ user: { ...user, role }, session_id: null })]);
    try {
      const denied = await restricted.call("raise_pull_request", { run_id: runId });
      assert.equal(denied.is_error, true);
      assert.match(denied.text, /Only Super admin/);
    } finally {
      await restricted.close();
    }
  }
  const previousProvider = process.env.AGENT_PROVIDER;
  try {
    process.env.AGENT_PROVIDER = "fake";
    const chat = await createChatSession(user);
    const turn = await startTurn(user, chat.session.id, `[[tool:raise_pull_request {"run_id":"${runId}"}]]`, { mcp_servers: [] });
    const result = await turn.run();
    assert.equal(result.error, null);
    assert.equal(result.assistant_message.run_id, runId);
    assert.deepEqual(result.assistant_message.data?.pull_request, {
      run_id: runId, branch: "ai-fix/test", base_branch: "main",
      manual_url: "https://github.com/e2e-org/e2e-repo/compare/main...ai-fix%2Ftest?expand=1",
    });
    const messages = await listMessages(user, chat.session.id);
    assert.deepEqual(messages.at(-1)?.data?.pull_request, result.assistant_message.data?.pull_request);
    assert.deepEqual(writes, [], "preparing chat choices must not create a PR");
  } finally {
    if (previousProvider === undefined) delete process.env.AGENT_PROVIDER;
    else process.env.AGENT_PROVIDER = previousProvider;
  }
  const result = await raisePullRequest(user, runId);
  assert.equal(result.pr_number, 42);
  assert.deepEqual(writes, ["POST api.github.com/repos/e2e-org/e2e-repo/pulls"]);
});

test("contributors cannot cancel another user's run", async () => {
  const { run_id: runId } = await startFix(user, { project_id: fixture.project_id, ticket_id: "42" });
  const contributor: AuthenticatedUser = { ...user, id: randomUUID(), role: "contributor" };
  await assert.rejects(cancelRun(contributor, runId), /only cancel their own/);
  const result = await pool.query<{ status: string }>("SELECT status FROM agent_runs WHERE id = $1", [runId]);
  assert.equal(result.rows[0].status, "queued");
  await cancelRun(user, runId);
});

test("a prepared fix is queued atomically with its job", async () => {
  const { run_id: runId } = await startFix(user, { project_id: fixture.project_id, ticket_id: "42" });
  await pool.query("UPDATE agent_runs SET status = 'prepared', fix_patch = 'saved patch' WHERE id = $1", [runId]);
  await pool.query(`CREATE OR REPLACE FUNCTION ${functionName}() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.kind = 'fix_run' AND NEW.payload->>'run_id' = '${runId}' THEN RAISE EXCEPTION 'injected enqueue failure'; END IF;
      RETURN NEW;
    END $$`);
  await pool.query(`CREATE TRIGGER ${triggerName} BEFORE INSERT ON jobs FOR EACH ROW EXECUTE FUNCTION ${functionName}()`);
  await assert.rejects(pushPreparedRun(user, runId), /injected enqueue failure/);
  const unchanged = await pool.query<{ status: string; push_requested_by_id: string | null }>(
    "SELECT status, push_requested_by_id FROM agent_runs WHERE id = $1", [runId],
  );
  assert.deepEqual(unchanged.rows[0], { status: "prepared", push_requested_by_id: null });
  await pool.query(`DROP TRIGGER ${triggerName} ON jobs`);
  const pushed = await pushPreparedRun(user, runId);
  assert.equal(pushed.status, "queued");
  const jobs = await pool.query<{ count: string }>(
    "SELECT count(*)::text AS count FROM jobs WHERE kind = 'fix_run' AND payload->>'run_id' = $1", [runId],
  );
  assert.equal(jobs.rows[0].count, "2");
  await pool.query("UPDATE agent_runs SET status = 'failed' WHERE id = $1", [runId]);
});

test("project policies are saved, bounded by team roles, and enforced on run start", async () => {
  const updated = await updateProjectSettings(user, fixture.project_id, {
    default_branch: "main",
    policy: { max_files_changed: 5, start_roles: ["super_admin"], push_roles: ["contributor"] },
    repo_memory: "Run tests with npm test. Never store credentials here.",
  });
  assert.equal(updated.policy.max_files_changed, 5);
  assert.deepEqual(updated.policy.push_roles, []);
  assert.match(updated.repo_memory, /npm test/);
  const saved = await getProjectSummary(fixture.org_id, fixture.project_id);
  assert.equal(saved.repo_memory, updated.repo_memory);
  await assert.rejects(
    updateProjectSettings(user, fixture.project_id, { default_branch: "missing", policy: {}, repo_memory: "" }),
    /available branches/,
  );
  const contributor: AuthenticatedUser = { ...user, id: randomUUID(), role: "contributor" };
  await assert.rejects(startFix(contributor, { project_id: fixture.project_id, ticket_id: "42" }), /not allowed to start/);
});

test("in-app run notifications respect preferences and support read state", async () => {
  await pool.query(
    "UPDATE agent_runs SET status = 'failed' WHERE project_id = $1 AND status IN ('queued', 'cloning', 'preparing', 'fixing', 'verifying', 'pushing', 'prepared', 'ready_for_test')",
    [fixture.project_id],
  );
  await updateProjectSettings(user, fixture.project_id, { default_branch: "main", policy: {}, repo_memory: "" });
  const defaults = await notificationPreferences(user.id);
  assert.ok(defaults.every((item) => item.enabled));
  const otherUserId = randomUUID();
  const run = await startFix(user, { project_id: fixture.project_id, ticket_id: "42" });
  let inbox = await listInbox(user.id);
  assert.ok(inbox.some((item) => item.run_id === run.run_id && item.event === "fix_started"));
  assert.ok((await unreadInboxCount(user.id)) > 0);
  const notification = inbox.find((item) => item.run_id === run.run_id);
  assert.ok(notification);
  await markInboxRead({ ...user, id: otherUserId }, notification.id);
  inbox = await listInbox(user.id);
  assert.equal(inbox.find((item) => item.id === notification.id)?.read_at, null);
  await markInboxRead(user, notification.id);
  inbox = await listInbox(user.id);
  assert.ok(inbox.find((item) => item.id === notification.id)?.read_at);
  await pool.query("UPDATE agent_runs SET status = 'failed' WHERE id = $1", [run.run_id]);

  await updateNotificationPreferences(user, ["fix_failed"]);
  const mutedRun = await startFix(user, { project_id: fixture.project_id, ticket_id: "43" });
  const muted = await pool.query("SELECT 1 FROM user_notifications WHERE user_id = $1 AND run_id = $2", [user.id, mutedRun.run_id]);
  assert.equal(muted.rowCount, 0);
  assert.ok((await notificationPreferences(otherUserId)).every((item) => item.enabled));
  await updateNotificationPreferences(user, ["fix_started", "input_needed", "fix_prepared", "fix_ready", "fix_failed", "pr_raised", "pr_merged", "pr_closed"]);
});

test("natural Jira references route before lookup and numeric ticket tools honor the focused project", async () => {
  const project = await pool.query<{ id: string }>(
    `INSERT INTO projects (org_id, name, default_branch, run_config, policy, created_by_id)
     SELECT org_id, $2, default_branch, run_config, '{}', created_by_id FROM projects WHERE id = $1 RETURNING id`,
    [fixture.project_id, `Jira references ${tag}`],
  );
  const projectId = project.rows[0].id;
  let toolbox: McpToolbox | undefined;
  try {
    await pool.query(
      `INSERT INTO ticket_integrations (org_id, project_id, provider, connection_id, site_url, cloud_id, project_key)
       SELECT org_id, $2, 'jira', connection_id, 'https://tickets.test', 'cloud-test', 'SCRUM'
       FROM ticket_integrations WHERE project_id = $1`,
      [fixture.project_id, projectId],
    );
    const calls: string[] = [];
    const fetchJira = async (url: string) => {
      calls.push(url);
      assert.match(url, /\/rest\/api\/3\/issue\/SCRUM-5\?/);
      return Response.json({ key: "SCRUM-5", fields: { summary: "Natural-language ticket" } });
    };
    const ticket = await fetchTicket(user, "please fix scrum 5", null, fetchJira);
    assert.equal(ticket.project_id, projectId);
    assert.equal(ticket.details.ticket_id, "SCRUM-5");
    await assert.rejects(fetchTicket(user, "fix scrum 5 and OPS-6", null, fetchJira), /choose one ticket/);
    assert.equal(calls.length, 1, "ambiguous references must not fetch either ticket");

    const chat = await createChatSession(user);
    await pool.query("UPDATE chat_sessions SET project_id = $2 WHERE id = $1", [chat.session.id, fixture.project_id]);
    toolbox = await McpToolbox.connect([platformServer({ user, session_id: chat.session.id })]);
    const focused = await toolbox.call("get_ticket", { ticket_id: "please read ticket 42" });
    assert.equal(focused.is_error, false, focused.text);
    assert.match(focused.text, /A test ticket/);
    const selected = await pool.query<{ project_id: string }>("SELECT project_id FROM chat_sessions WHERE id = $1", [chat.session.id]);
    assert.equal(selected.rows[0].project_id, fixture.project_id);
  } finally {
    await toolbox?.close();
    await pool.query("DELETE FROM projects WHERE id = $1", [projectId]);
  }
});
