import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import Fastify, { type FastifyInstance } from "fastify";
import { seedE2E } from "../../scripts/e2e-seed.js";
import { pool } from "../../src/db.js";
import {
  approveTicketAutomationProposal,
  findAutomationIntegration,
  listTicketAutomationProposals,
  recordTicketAutomationDelivery,
  rejectTicketAutomationProposal,
  saveTicketAutomationConfig,
} from "../../src/ticket-automation/service.js";
import { ticketFingerprint, type TicketDetails } from "../../src/tickets/common.js";
import type { AuthenticatedUser } from "../../src/models.js";
import { settings } from "../../src/config.js";
import { webhookRoutes } from "../../src/routes/webhooks.js";
import { startFix } from "../../src/runs/service.js";

let orgId = "";
let projectId = "";
let integration: NonNullable<Awaited<ReturnType<typeof findAutomationIntegration>>>;
let user: AuthenticatedUser;
let beforeRunCount = 0;
let originalPolicy: unknown;
const originalFetch = globalThis.fetch;
let fetchedTitle = "Changed after proposal";
const fixtureId = randomUUID();
const fixtureEmail = `ticket-automation-${fixtureId}@${fixtureId}.test`;
const fixtureProject = `Ticket Automation ${fixtureId}`;
const fixtureBoardsUrl = `http://127.0.0.1:4010/ticket-automation-${fixtureId}`;
const deliveryPrefix = `ticket-automation-${fixtureId}`;
const testTicketId = String(100_000_000 + Math.floor(Math.random() * 800_000_000));
let testApp: FastifyInstance | null = null;
const originalAzureSecret = settings.WEBHOOKS_AZURE_DEVOPS_SECRET;
const originalJiraSecret = settings.WEBHOOKS_JIRA_SECRET;

const azureFields = (title: string) => ({
  "System.TeamProject": "E2E",
  "System.Title": title,
  "System.WorkItemType": "Bug",
  "System.State": "New",
  "System.Tags": "agent-fix",
  "System.Description": "<p>A test issue</p>",
});

const ticket = (title: string): TicketDetails => ({
  provider: "azure_boards",
  ticket_id: testTicketId,
  url: `https://dev.azure.com/e2e-org/E2E/_workitems/edit/${testTicketId}`,
  title,
  type: "Bug",
  status: "New",
  priority: null,
  severity: null,
  assignee: null,
  reporter: null,
  labels: ["agent-fix"],
  created_at: null,
  updated_at: null,
  description: "A test issue",
  acceptance_criteria: null,
  steps_to_reproduce: null,
  comments: [],
  attachments: [],
  related: [],
  raw: { fields: azureFields(title), relations: [] },
});

function mockAzureTicketReads(getTitle: (read: number) => string) {
  let reads = 0;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes(`/_apis/wit/workitems/${testTicketId}?`)) {
      reads += 1;
      return Response.json({
        id: Number(testTicketId),
        fields: azureFields(getTitle(reads)),
        relations: [],
        _links: { html: { href: `https://dev.azure.com/e2e-org/E2E/_workitems/edit/${testTicketId}` } },
      });
    }
    if (url.includes("/comments?")) return Response.json({ comments: [] });
    throw new Error(`Unexpected external request to ${url}`);
  };
  return () => reads;
}

before(async () => {
  const seeded = await seedE2E({
    E2E_EMAIL: fixtureEmail,
    E2E_PROJECT: fixtureProject,
    E2E_BOARDS_URL: fixtureBoardsUrl,
  });
  orgId = seeded.org_id;
  projectId = seeded.project_id;
  const integrationResult = await pool.query<NonNullable<Awaited<ReturnType<typeof findAutomationIntegration>>>>(
    `SELECT t.id, t.org_id, t.project_id, t.provider, t.connection_id, t.site_url, t.cloud_id, t.project_key,
            t.acceptance_criteria_field, p.name AS project_name, p.ticket_automation
     FROM ticket_integrations t JOIN projects p ON p.id = t.project_id
     WHERE t.project_id = $1`,
    [projectId],
  );
  integration = integrationResult.rows[0];
  assert.ok(integration);
  const projectSettings = await pool.query<{ policy: unknown }>("SELECT policy FROM projects WHERE id = $1", [projectId]);
  originalPolicy = projectSettings.rows[0].policy;
  await pool.query("UPDATE projects SET ticket_automation = $2 WHERE id = $1", [projectId, JSON.stringify({ enabled: true, trigger_label: "agent-fix" })]);
  const result = await pool.query<{ id: string; email: string; role: AuthenticatedUser["role"] }>(
    "SELECT id, email, role FROM users WHERE id = $1",
    [seeded.user_id],
  );
  user = { ...result.rows[0], org_id: orgId, name: "Automation test", session_id: "test-session" };
  beforeRunCount = Number((await pool.query<{ count: string }>("SELECT count(*)::text AS count FROM agent_runs WHERE project_id = $1", [projectId])).rows[0].count);
});

after(async () => {
  globalThis.fetch = originalFetch;
  await testApp?.close();
  if (!orgId) {
    const owner = await pool.query<{ org_id: string }>("SELECT org_id FROM users WHERE email = $1", [fixtureEmail]);
    orgId = owner.rows[0]?.org_id ?? "";
  }
  if (orgId) {
    const cleanup = await pool.connect();
    try {
      await cleanup.query("BEGIN");
      await cleanup.query("DELETE FROM audit_log WHERE org_id = $1", [orgId]);
      await cleanup.query("DELETE FROM webhook_events WHERE provider = 'azure_boards' AND delivery_id LIKE $1", [`${deliveryPrefix}-%`]);
      await cleanup.query("DELETE FROM orgs WHERE id = $1", [orgId]);
      await cleanup.query("COMMIT");
    } catch (error) {
      await cleanup.query("ROLLBACK");
      throw error;
    } finally {
      cleanup.release();
    }
  }
  settings.WEBHOOKS_AZURE_DEVOPS_SECRET = originalAzureSecret;
  settings.WEBHOOKS_JIRA_SECRET = originalJiraSecret;
  await pool.end();
});

test("ticket automation atomically deduplicates replayed deliveries and identical ticket snapshots", async () => {
  const payload = {
    provider: "azure_boards" as const,
    event: "workitem.updated",
    integration,
    ticket: ticket("Deduplicated"),
  };
  const created = await recordTicketAutomationDelivery({ ...payload, delivery_id: `${deliveryPrefix}-dedup-1` });
  assert.equal(created.status, "proposal_created");
  const replay = await recordTicketAutomationDelivery({ ...payload, delivery_id: `${deliveryPrefix}-dedup-1` });
  assert.equal(replay.status, "duplicate");
  const sameContent = await recordTicketAutomationDelivery({ ...payload, delivery_id: `${deliveryPrefix}-dedup-2` });
  assert.equal(sameContent.status, "proposal_exists");
});

test("approval re-fetches ticket content and creates a fresh proposal instead of starting stale work", async () => {
  const inserted = await recordTicketAutomationDelivery({
    provider: "azure_boards",
    delivery_id: `${deliveryPrefix}-stale-1`,
    event: "workitem.updated",
    integration,
    ticket: ticket("Reviewed title"),
  });
  assert.equal(inserted.status, "proposal_created");
  assert.ok(inserted.proposal_id);

  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes(`/_apis/wit/workitems/${testTicketId}?`)) {
      return Response.json({
        id: Number(testTicketId),
        fields: {
          "System.TeamProject": "E2E",
          "System.Title": fetchedTitle,
          "System.WorkItemType": "Bug",
          "System.State": "New",
          "System.Tags": "agent-fix",
          "System.Description": "<p>Changed content</p>",
        },
        _links: { html: { href: `https://dev.azure.com/e2e-org/E2E/_workitems/edit/${testTicketId}` } },
      });
    }
    if (url.includes("/comments?")) return Response.json({ comments: [] });
    throw new Error(`Unexpected external request to ${url}`);
  };

  await assert.rejects(approveTicketAutomationProposal(user, inserted.proposal_id), (error: unknown) =>
    error instanceof Error && "statusCode" in error && error.statusCode === 409,
  );
  const proposals = await pool.query<{ status: string; title: string }>(
    `SELECT status, ticket_snapshot->>'title' AS title FROM ticket_automation_proposals
     WHERE project_id = $1 AND external_id = $2 ORDER BY created_at`,
    [projectId, testTicketId],
  );
  assert.ok(proposals.rows.some((row) => row.status === "stale" && row.title === "Reviewed title"));
  assert.ok(proposals.rows.some((row) => row.status === "pending" && row.title === "Changed after proposal"));
  const runs = await pool.query<{ count: string }>("SELECT count(*)::text AS count FROM agent_runs WHERE project_id = $1", [projectId]);
  assert.equal(Number(runs.rows[0].count), beforeRunCount);
});

test("startFix rejects content changed during its own ticket re-fetch before queueing work", async () => {
  const created = await recordTicketAutomationDelivery({
    provider: "azure_boards",
    delivery_id: `${deliveryPrefix}-second-read-race`,
    event: "workitem.updated",
    integration,
    ticket: ticket("Race review"),
  });
  assert.ok(created.proposal_id);

  const readCount = mockAzureTicketReads((read) => read === 1 ? "Race review" : "Changed between approval reads");
  await assert.rejects(approveTicketAutomationProposal(user, created.proposal_id), (error: unknown) =>
    error instanceof Error && "statusCode" in error && error.statusCode === 409,
  );
  assert.equal(readCount(), 2);

  const states = await pool.query<{ status: string; title: string }>(
    `SELECT status, ticket_snapshot->>'title' AS title FROM ticket_automation_proposals
     WHERE project_id = $1 AND external_id = $2 ORDER BY created_at`,
    [projectId, testTicketId],
  );
  assert.ok(states.rows.some((item) => item.status === "stale" && item.title === "Race review"));
  assert.ok(states.rows.some((item) => item.status === "pending" && item.title === "Changed between approval reads"));
  const runCount = Number((await pool.query<{ count: string }>(
    "SELECT count(*)::text AS count FROM agent_runs WHERE project_id = $1",
    [projectId],
  )).rows[0].count);
  assert.equal(runCount, beforeRunCount);
});

test("startFix commits the run, proposal link, and claim consumption atomically", async () => {
  const title = "Atomically link committed run";
  const created = await recordTicketAutomationDelivery({
    provider: "azure_boards",
    delivery_id: `${deliveryPrefix}-recover-run`,
    event: "workitem.updated",
    integration,
    ticket: ticket(title),
  });
  assert.ok(created.proposal_id);
  const claimId = randomUUID();
  await pool.query(
    `UPDATE ticket_automation_proposals
     SET status = 'approving', approved_by_id = $2, reviewed_at = now(), approval_claim_id = $3
     WHERE id = $1`,
    [created.proposal_id, user.id, claimId],
  );
  mockAzureTicketReads(() => title);
  const contentHash = ticketFingerprint(ticket(title));
  const started = await startFix(user, {
    project_id: projectId,
    ticket_id: testTicketId,
    expected_ticket_fingerprint: contentHash,
    automation_claim: { proposal_id: created.proposal_id, claim_id: claimId, content_hash: contentHash },
  });
  try {
    const linked = await pool.query<{ status: string; run_id: string }>(
      "SELECT status, run_id FROM ticket_automation_proposals WHERE id = $1",
      [created.proposal_id],
    );
    assert.deepEqual(linked.rows[0], { status: "started", run_id: started.run_id });
    await pool.query(
      `UPDATE ticket_automation_proposals
       SET status = 'approving', approved_by_id = $2, approval_claim_id = $3, reviewed_at = now()
       WHERE id = $1`,
      [created.proposal_id, user.id, randomUUID()],
    );
    const recovered = await approveTicketAutomationProposal(user, created.proposal_id);
    assert.deepEqual(recovered, { proposal_id: created.proposal_id, run_id: started.run_id, status: "started" });
    const matchingRuns = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM agent_runs
       WHERE project_id = $1 AND ticket_snapshot->>'ticket_id' = $2`,
      [projectId, testTicketId],
    );
    assert.equal(Number(matchingRuns.rows[0].count), 1);
  } finally {
    await pool.query("DELETE FROM jobs WHERE payload->>'run_id' = $1", [started.run_id]);
    await pool.query("DELETE FROM agent_runs WHERE id = $1", [started.run_id]);
  }
});

test("recovery and rejection fence a paused handler before its late run insert", async () => {
  const title = "Reject while handler is paused";
  const created = await recordTicketAutomationDelivery({
    provider: "azure_boards",
    delivery_id: `${deliveryPrefix}-late-insert-fence`,
    event: "workitem.updated",
    integration,
    ticket: ticket(title),
  });
  assert.ok(created.proposal_id);
  const claimId = randomUUID();
  const contentHash = ticketFingerprint(ticket(title));
  await pool.query(
    `UPDATE ticket_automation_proposals
     SET status = 'approving', approved_by_id = $2, reviewed_at = now(), approval_claim_id = $3
     WHERE id = $1`,
    [created.proposal_id, user.id, claimId],
  );

  let releaseTicketRead!: () => void;
  let signalTicketRead!: () => void;
  const ticketReadStarted = new Promise<void>((resolve) => { signalTicketRead = resolve; });
  const ticketReadGate = new Promise<void>((resolve) => { releaseTicketRead = resolve; });
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes(`/_apis/wit/workitems/${testTicketId}?`)) {
      signalTicketRead();
      await ticketReadGate;
      return Response.json({
        id: Number(testTicketId),
        fields: azureFields(title),
        relations: [],
        _links: { html: { href: `https://dev.azure.com/e2e-org/E2E/_workitems/edit/${testTicketId}` } },
      });
    }
    if (url.includes("/comments?")) return Response.json({ comments: [] });
    throw new Error(`Unexpected external request to ${url}`);
  };

  const lateStart = startFix(user, {
    project_id: projectId,
    ticket_id: testTicketId,
    expected_ticket_fingerprint: contentHash,
    automation_claim: { proposal_id: created.proposal_id, claim_id: claimId, content_hash: contentHash },
  });
  await ticketReadStarted;
  await listTicketAutomationProposals(user, ["pending"]);
  const recovered = await pool.query<{ status: string; approval_claim_id: string | null }>(
    "SELECT status, approval_claim_id FROM ticket_automation_proposals WHERE id = $1",
    [created.proposal_id],
  );
  assert.deepEqual(recovered.rows[0], { status: "pending", approval_claim_id: null });
  await rejectTicketAutomationProposal(user, created.proposal_id);
  releaseTicketRead();

  await assert.rejects(lateStart, (error: unknown) =>
    error instanceof Error && "statusCode" in error && error.statusCode === 409,
  );
  const finalProposal = await pool.query<{ status: string; run_id: string | null }>(
    "SELECT status, run_id FROM ticket_automation_proposals WHERE id = $1",
    [created.proposal_id],
  );
  assert.deepEqual(finalProposal.rows[0], { status: "rejected", run_id: null });
  const queuedRuns = await pool.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM agent_runs
     WHERE project_id = $1 AND ticket_snapshot->>'ticket_id' = $2`,
    [projectId, testTicketId],
  );
  assert.equal(Number(queuedRuns.rows[0].count), 0);
});

test("releases a claim with no committed run and requires a fresh explicit approval", async () => {
  const created = await recordTicketAutomationDelivery({
    provider: "azure_boards",
    delivery_id: `${deliveryPrefix}-concurrency`,
    event: "workitem.updated",
    integration,
    ticket: ticket("Claimed once"),
  });
  assert.ok(created.proposal_id);
  await pool.query(
    "UPDATE ticket_automation_proposals SET status = 'approving', approved_by_id = $2, approval_claim_id = $3 WHERE id = $1",
    [created.proposal_id, user.id, randomUUID()],
  );
  await assert.rejects(approveTicketAutomationProposal(user, created.proposal_id), /explicitly approve again/);
  const state = await pool.query<{ status: string; approved_by_id: string | null }>(
    "SELECT status, approved_by_id FROM ticket_automation_proposals WHERE id = $1",
    [created.proposal_id],
  );
  assert.deepEqual(state.rows[0], { status: "pending", approved_by_id: null });
});

test("proposal inbox and decisions enforce tenant and project start-role boundaries", async () => {
  const created = await recordTicketAutomationDelivery({
    provider: "azure_boards",
    delivery_id: `${deliveryPrefix}-access-boundary`,
    event: "workitem.updated",
    integration,
    ticket: ticket("Access boundary"),
  });
  assert.ok(created.proposal_id);

  const otherTenant = { ...user, org_id: "00000000-0000-4000-8000-000000000099" };
  assert.deepEqual((await listTicketAutomationProposals(otherTenant, ["pending"])).items, []);
  await assert.rejects(rejectTicketAutomationProposal(otherTenant, created.proposal_id), /Ticket automation proposal not found/);

  await pool.query("UPDATE projects SET policy = $2 WHERE id = $1", [projectId, JSON.stringify({ start_roles: ["contributor"] })]);
  try {
    await assert.rejects(approveTicketAutomationProposal(user, created.proposal_id), /not allowed to start runs/);
    await assert.rejects(rejectTicketAutomationProposal(user, created.proposal_id), /not allowed to start runs/);
    await assert.rejects(saveTicketAutomationConfig({ ...user, role: "contributor" }, projectId, { enabled: false, trigger_label: "agent-fix" }), /Only a Super admin/);
  } finally {
    await pool.query("UPDATE projects SET policy = $2 WHERE id = $1", [projectId, originalPolicy]);
  }
});

test("webhook handlers authenticate and explicitly reject unsupported ticket payload shapes", async () => {
  settings.WEBHOOKS_AZURE_DEVOPS_SECRET = "test-boards-secret";
  settings.WEBHOOKS_JIRA_SECRET = "test-jira-secret";
  fetchedTitle = "Created from webhook event";
  mockAzureTicketReads(() => fetchedTitle);
  testApp = Fastify({ logger: false });
  await testApp.register(webhookRoutes);

  const validAzureEvent = await testApp.inject({
    method: "POST",
    url: "/webhooks/azure-boards",
    headers: { authorization: `Basic ${Buffer.from("hook:test-boards-secret").toString("base64")}` },
    payload: {
      id: `${deliveryPrefix}-webhook`,
      eventType: "workitem.updated",
      resource: { id: Number(testTicketId), revision: { fields: { "System.TeamProject": "E2E" } } },
      resourceContainers: { collection: { baseUrl: integration?.site_url } },
    },
  });
  assert.equal(validAzureEvent.statusCode, 202);
  const created = validAzureEvent.json() as { status: string; proposal_id?: string };
  assert.equal(created.status, "proposal_created");
  assert.ok(created.proposal_id);
  assert.equal(
    Number((await pool.query<{ count: string }>("SELECT count(*)::text AS count FROM agent_runs WHERE project_id = $1", [projectId])).rows[0].count),
    beforeRunCount,
    "inbound ticket webhooks must never start model work",
  );

  const badAuth = await testApp.inject({
    method: "POST",
    url: "/webhooks/azure-boards",
    payload: {},
  });
  assert.equal(badAuth.statusCode, 401);

  const azureShape = await testApp.inject({
    method: "POST",
    url: "/webhooks/azure-boards",
    headers: { authorization: `Basic ${Buffer.from("hook:test-boards-secret").toString("base64")}` },
    payload: { id: "shape-test-1", eventType: "workitem.updated", resource: { id: 48321 } },
  });
  assert.equal(azureShape.statusCode, 400);
  assert.deepEqual(azureShape.json(), { status: "rejected", reason: "unsupported_azure_boards_workitem_updated_shape" });

  const jiraShape = await testApp.inject({
    method: "POST",
    url: "/webhooks/jira",
    headers: { "x-sdlc-webhook-secret": "test-jira-secret", "x-atlassian-webhook-identifier": "shape-test-jira" },
    payload: { webhookEvent: "jira:issue_updated", issue: { key: "BUG-1" } },
  });
  assert.equal(jiraShape.statusCode, 400);
  assert.deepEqual(jiraShape.json(), { status: "rejected", reason: "unsupported_jira_issue_event_shape" });
});
