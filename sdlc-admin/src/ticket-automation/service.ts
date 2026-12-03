import { randomUUID } from "node:crypto";
import { audit } from "../audit.js";
import { inTransaction, pool, type Queryable } from "../db.js";
import { AppError, conflict, forbidden, notFound } from "../errors.js";
import { adminRoles, hasRole, memberRoles, type AuthenticatedUser } from "../models.js";
import { assertProjectRole, defaultPolicy, type IntegrationRow } from "../projects.js";
import { fetchTicket } from "../tickets/service.js";
import {
  ticketFingerprint,
  TicketSnapshotChangedError,
  type TicketDetails,
  type TicketProvider,
} from "../tickets/common.js";
import { startFix } from "../runs/service.js";
import { firstDelivery } from "../webhooks/service.js";

export interface TicketAutomationConfig {
  enabled: boolean;
  trigger_label: string;
}

const defaultConfig: TicketAutomationConfig = { enabled: false, trigger_label: "agent-fix" };

function normalizedConfig(value: unknown): TicketAutomationConfig {
  if (!value || typeof value !== "object") return defaultConfig;
  const saved = value as Partial<TicketAutomationConfig>;
  return {
    enabled: saved.enabled === true,
    trigger_label: typeof saved.trigger_label === "string" && saved.trigger_label.trim()
      ? saved.trigger_label.trim()
      : defaultConfig.trigger_label,
  };
}

const approvalLockKey = (proposalId: string) => `ticket-automation-approval:${proposalId}`;

async function assertAutomationAccess(user: AuthenticatedUser, projectId: string): Promise<void> {
  if (!hasRole(user.role, memberRoles)) throw forbidden();
  await assertProjectRole(user, projectId, "start");
}

export async function getTicketAutomationConfig(orgId: string, projectId: string) {
  const result = await pool.query<{ ticket_automation: unknown; provider: TicketProvider | null }>(
    `SELECT p.ticket_automation, t.provider
     FROM projects p LEFT JOIN ticket_integrations t ON t.project_id = p.id
     WHERE p.id = $1 AND p.org_id = $2`,
    [projectId, orgId],
  );
  const row = result.rows[0];
  if (!row) throw notFound("Project not found");
  return { config: normalizedConfig(row.ticket_automation), ticket_provider: row.provider };
}

export async function saveTicketAutomationConfig(
  user: AuthenticatedUser,
  projectId: string,
  input: TicketAutomationConfig,
) {
  if (!hasRole(user.role, adminRoles)) throw forbidden("Only a Super admin can configure ticket automation");
  const config = normalizedConfig(input);
  if (config.trigger_label.length > 100) throw new AppError(400, "Trigger label must not exceed 100 characters");
  const result = await pool.query<{ id: string }>(
    `UPDATE projects p
     SET ticket_automation = $3
     WHERE p.id = $1 AND p.org_id = $2
       AND (NOT $4 OR EXISTS (SELECT 1 FROM ticket_integrations t WHERE t.project_id = p.id))
     RETURNING p.id`,
    [projectId, user.org_id, JSON.stringify(config), config.enabled],
  );
  if (!result.rowCount) {
    const project = await pool.query("SELECT 1 FROM projects WHERE id = $1 AND org_id = $2", [projectId, user.org_id]);
    if (!project.rowCount) throw notFound("Project not found");
    throw new AppError(412, "Connect Jira or Azure Boards to this project before enabling ticket automation");
  }
  await audit(user.org_id, user.email, "ticket_automation.configure", { project_id: projectId, ...config });
  return getTicketAutomationConfig(user.org_id, projectId);
}

interface AutomationIntegration extends IntegrationRow {
  org_id: string;
  project_id: string;
  project_name: string;
  ticket_automation: unknown;
}

/** Resolves the external project's integration without crossing the current ticket provider or tenant. */
export async function findAutomationIntegration(
  provider: TicketProvider,
  externalProjectKey: string,
  siteUrl?: string | null,
): Promise<AutomationIntegration | null> {
  const result = await pool.query<AutomationIntegration>(
    `SELECT t.id, t.org_id, t.project_id, t.provider, t.connection_id, t.site_url, t.cloud_id, t.project_key,
            t.acceptance_criteria_field, p.name AS project_name, p.ticket_automation
     FROM ticket_integrations t JOIN projects p ON p.id = t.project_id
     WHERE t.provider = $1 AND lower(t.project_key) = lower($2)
       AND ($3::text IS NULL OR lower(rtrim(t.site_url, '/')) = lower(rtrim($3, '/')))`,
    [provider, externalProjectKey, siteUrl ?? null],
  );
  // Jira keys and Azure project names are not globally unique; never guess across tenants/sites.
  return result.rows.length === 1 ? result.rows[0] : null;
}

export async function recordTicketAutomationDelivery(input: {
  provider: TicketProvider;
  delivery_id: string;
  event: string;
  integration: AutomationIntegration | null;
  ticket: TicketDetails | null;
  ignore_reason?: string;
}): Promise<{ status: "duplicate" | "ignored" | "proposal_created" | "proposal_exists"; proposal_id?: string; reason?: string }> {
  return inTransaction(async (db) => {
    const first = await firstDelivery(input.provider, input.delivery_id, input.event, db);
    if (!first) return { status: "duplicate" };
    if (input.ignore_reason || !input.integration) {
      const reason = input.ignore_reason ?? "no_project_integration";
      await audit(null, `webhook:${input.provider}`, "ticket_automation.event_ignored", {
        event: input.event, delivery_id: input.delivery_id, reason,
      }, db);
      return { status: "ignored", reason };
    }
    const currentProject = await db.query<{ ticket_automation: unknown; integration_id: string; provider: TicketProvider }>(
      `SELECT p.ticket_automation, t.id AS integration_id, t.provider
       FROM projects p JOIN ticket_integrations t ON t.project_id = p.id
       WHERE p.id = $1 AND p.org_id = $2 FOR SHARE OF p, t`,
      [input.integration.project_id, input.integration.org_id],
    );
    if (!currentProject.rows[0] || currentProject.rows[0].integration_id !== input.integration.id || currentProject.rows[0].provider !== input.provider) {
      await audit(input.integration.org_id, `webhook:${input.provider}`, "ticket_automation.event_ignored", {
        project_id: input.integration.project_id, event: input.event, delivery_id: input.delivery_id, reason: "integration_changed",
      }, db);
      return { status: "ignored", reason: "integration_changed" };
    }
    const config = normalizedConfig(currentProject.rows[0].ticket_automation);
    if (!config.enabled || !input.ticket || !input.ticket.labels.some((label) => label.toLocaleLowerCase() === config.trigger_label.toLocaleLowerCase())) {
      const reason = !config.enabled ? "automation_disabled" : "trigger_label_not_present";
      await audit(input.integration.org_id, `webhook:${input.provider}`, "ticket_automation.event_ignored", {
        project_id: input.integration.project_id, ticket_id: input.ticket?.ticket_id ?? null,
        event: input.event, delivery_id: input.delivery_id, reason,
      }, db);
      return { status: "ignored", reason };
    }

    const hash = ticketFingerprint(input.ticket);
    const inserted = await db.query<{ id: string }>(
      `INSERT INTO ticket_automation_proposals
       (org_id, project_id, integration_id, provider, external_id, trigger_label, content_hash, ticket_snapshot, source_delivery_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (integration_id, external_id, content_hash) DO NOTHING
       RETURNING id`,
      [
        input.integration.org_id,
        input.integration.project_id,
        input.integration.id,
        input.provider,
        input.ticket.ticket_id,
        config.trigger_label,
        hash,
        JSON.stringify(input.ticket),
        input.delivery_id.slice(0, 200),
      ],
    );
    if (!inserted.rowCount) return { status: "proposal_exists" };
    await audit(input.integration.org_id, `webhook:${input.provider}`, "ticket_automation.proposal_created", {
      proposal_id: inserted.rows[0].id,
      project_id: input.integration.project_id,
      ticket_id: input.ticket.ticket_id,
      trigger_label: config.trigger_label,
      delivery_id: input.delivery_id,
    }, db);
    return { status: "proposal_created", proposal_id: inserted.rows[0].id };
  });
}

interface ProposalRow {
  id: string;
  org_id: string;
  project_id: string;
  project_name: string;
  integration_id: string;
  provider: TicketProvider;
  external_id: string;
  trigger_label: string;
  content_hash: string;
  ticket_snapshot: TicketDetails;
  source_delivery_id: string;
  status: "pending" | "approving" | "started" | "rejected" | "stale";
  run_id: string | null;
  approved_by_id: string | null;
  rejected_by_id: string | null;
  created_at: Date;
  reviewed_at: Date | null;
  approved_by_email: string | null;
  rejected_by_email: string | null;
  start_roles: string[] | null;
}

const proposalFrom = `ticket_automation_proposals a
  JOIN projects p ON p.id = a.project_id
  LEFT JOIN users au ON au.id = a.approved_by_id
  LEFT JOIN users ru ON ru.id = a.rejected_by_id`;
const proposalColumns = `a.id, a.org_id, a.project_id, p.name AS project_name, a.integration_id, a.provider, a.external_id,
  a.trigger_label, a.content_hash, a.ticket_snapshot, a.source_delivery_id, a.status, a.run_id,
  a.approved_by_id, a.rejected_by_id, a.created_at, a.reviewed_at,
  au.email AS approved_by_email, ru.email AS rejected_by_email, p.policy->'start_roles' AS start_roles`;

function proposalOut(row: ProposalRow) {
  return {
    ...row,
    created_at: row.created_at.toISOString(),
    reviewed_at: row.reviewed_at?.toISOString() ?? null,
  };
}

export async function listTicketAutomationProposals(user: AuthenticatedUser, statuses?: string[]) {
  if (!hasRole(user.role, memberRoles)) throw forbidden();
  const load = (filterStatuses?: string[]) => pool.query<ProposalRow>(
    `SELECT ${proposalColumns} FROM ${proposalFrom}
     WHERE a.org_id = $1 AND ($2::text[] IS NULL OR a.status = ANY($2))
     ORDER BY a.created_at DESC LIMIT 200`,
    [user.org_id, filterStatuses?.length ? filterStatuses : null],
  );
  const visible = (items: ProposalRow[]) =>
    items.filter((row) => defaultPolicy({ start_roles: row.start_roles as AuthenticatedUser["role"][] | undefined }).start_roles.includes(user.role));
  for (const row of visible((await load(["approving"])).rows)) {
    await recoverApprovalClaim(user, row.id);
  }
  const rows = (await load(statuses)).rows;
  return {
    items: visible(rows)
      .map(proposalOut),
  };
}

async function proposal(orgId: string, proposalId: string): Promise<ProposalRow> {
  const result = await pool.query<ProposalRow>(
    `SELECT ${proposalColumns} FROM ${proposalFrom} WHERE a.id = $1 AND a.org_id = $2`,
    [proposalId, orgId],
  );
  if (!result.rows[0]) throw notFound("Ticket automation proposal not found");
  return result.rows[0];
}

type ClaimRecovery =
  | { kind: "started"; run_id: string }
  | { kind: "released" | "busy" | "unchanged" };

/** Invalidates an abandoned claim; startFix checks the same token in its run-insert transaction. */
async function recoverApprovalClaim(user: AuthenticatedUser, proposalId: string): Promise<ClaimRecovery> {
  const lockClient = await pool.connect();
  let lock: { rows: Array<{ locked: boolean }> };
  try {
    lock = await lockClient.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_lock(hashtext($1)) AS locked",
      [approvalLockKey(proposalId)],
    );
  } catch (error) {
    lockClient.release();
    throw error;
  }
  if (!lock.rows[0]?.locked) {
    lockClient.release();
    return { kind: "busy" };
  }
  try {
    return await inTransaction(async (db) => {
      const current = await db.query<{
        id: string;
        org_id: string;
        project_id: string;
        external_id: string;
        content_hash: string;
        status: string;
        run_id: string | null;
        approved_by_id: string | null;
      }>(
        `SELECT id, org_id, project_id, external_id, content_hash, status, run_id, approved_by_id
         FROM ticket_automation_proposals WHERE id = $1 AND org_id = $2 FOR UPDATE`,
        [proposalId, user.org_id],
      );
      const row = current.rows[0];
      if (!row) return { kind: "unchanged" };
      if (row.status === "started" && row.run_id) return { kind: "started", run_id: row.run_id };
      if (row.status !== "approving") return { kind: "unchanged" };
      if (row.run_id) {
        const linked = await db.query<{ id: string; requested_by_id: string | null; ticket_snapshot: TicketDetails }>(
          `SELECT id, requested_by_id, ticket_snapshot FROM agent_runs
           WHERE id = $1 AND org_id = $2 AND project_id = $3
             AND ticket_snapshot->>'provider' <> 'user_request'`,
          [row.run_id, row.org_id, row.project_id],
        );
        const run = linked.rows[0];
        if (
          !run ||
          run.requested_by_id !== row.approved_by_id ||
          ticketFingerprint(run.ticket_snapshot) !== row.content_hash
        ) {
          await audit(user.org_id, user.email, "ticket_automation.proposal_recovery_unresolved", {
            proposal_id: row.id, project_id: row.project_id, ticket_id: row.external_id, run_id: row.run_id,
          }, db);
          return { kind: "unchanged" };
        }
        await db.query(
          `UPDATE ticket_automation_proposals
           SET status = 'started', approval_claim_id = NULL
           WHERE id = $1 AND status = 'approving' AND run_id = $2`,
          [row.id, run.id],
        );
        await audit(user.org_id, user.email, "ticket_automation.proposal_recovered", {
          proposal_id: row.id, project_id: row.project_id, ticket_id: row.external_id, run_id: run.id,
        }, db);
        return { kind: "started", run_id: run.id };
      }

      const released = await db.query(
        `UPDATE ticket_automation_proposals
         SET status = 'pending', approved_by_id = NULL, reviewed_at = NULL, approval_claim_id = NULL
         WHERE id = $1 AND status = 'approving'`,
        [row.id],
      );
      if (!released.rowCount) return { kind: "unchanged" };
      await audit(user.org_id, user.email, "ticket_automation.proposal_claim_recovered", {
        proposal_id: row.id, project_id: row.project_id, ticket_id: row.external_id,
        reason: "claim_invalidated_no_automatic_retry_requires_explicit_reapproval",
      }, db);
      return { kind: "released" };
    });
  } finally {
    try {
      await lockClient.query("SELECT pg_advisory_unlock(hashtext($1))", [approvalLockKey(proposalId)]);
    } finally {
      lockClient.release();
    }
  }
}

async function addFreshProposal(db: Queryable, row: ProposalRow, ticket: TicketDetails) {
  const result = await db.query<{ id: string }>(
    `INSERT INTO ticket_automation_proposals
     (org_id, project_id, integration_id, provider, external_id, trigger_label, content_hash, ticket_snapshot, source_delivery_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     ON CONFLICT (integration_id, external_id, content_hash) DO NOTHING
     RETURNING id`,
    [
      row.org_id,
      row.project_id,
      row.integration_id,
      row.provider,
      ticket.ticket_id,
      row.trigger_label,
      ticketFingerprint(ticket),
      JSON.stringify(ticket),
      row.source_delivery_id,
    ],
  );
  return result.rows[0]?.id ?? null;
}

async function staleProposal(
  user: AuthenticatedUser,
  row: ProposalRow,
  ticket: TicketDetails,
  expectedStatus: "pending" | "approving",
  claimId: string | null = null,
): Promise<string | null> {
  return inTransaction(async (db) => {
    const changed = await db.query(
      `UPDATE ticket_automation_proposals
       SET status = 'stale', reviewed_at = now(), approved_by_id = NULL, approval_claim_id = NULL
       WHERE id = $1 AND status = $2 AND ($2 <> 'approving' OR approval_claim_id = $3)`,
      [row.id, expectedStatus, claimId],
    );
    if (!changed.rowCount) throw conflict("This proposal was already reviewed; refresh the inbox");
    let replacementId: string | null = null;
    const current = await db.query<{ ticket_automation: unknown; integration_id: string; provider: TicketProvider }>(
      `SELECT p.ticket_automation, t.id AS integration_id, t.provider
       FROM projects p JOIN ticket_integrations t ON t.project_id = p.id
       WHERE p.id = $1 AND p.org_id = $2 FOR SHARE OF p, t`,
      [row.project_id, user.org_id],
    );
    const config = normalizedConfig(current.rows[0]?.ticket_automation);
    if (
      current.rows[0]?.integration_id === row.integration_id &&
      current.rows[0]?.provider === row.provider &&
      config.enabled &&
      config.trigger_label.toLocaleLowerCase() === row.trigger_label.toLocaleLowerCase() &&
      ticket.labels.some((label) => label.toLocaleLowerCase() === row.trigger_label.toLocaleLowerCase())
    ) {
      replacementId = await addFreshProposal(db, row, ticket);
    }
    await audit(user.org_id, user.email, "ticket_automation.proposal_stale", {
      proposal_id: row.id, replacement_proposal_id: replacementId, project_id: row.project_id,
      ticket_id: row.external_id, changed_during: expectedStatus,
    }, db);
    return replacementId;
  });
}

function staleProposalConflict(replacementId: string | null): AppError {
  return conflict(replacementId
    ? "The ticket changed after review. A new proposal was added; review it before approving."
    : "The ticket changed and no longer matches an enabled trigger. This proposal is stale and was not started.");
}

export async function approveTicketAutomationProposal(user: AuthenticatedUser, proposalId: string) {
  const row = await proposal(user.org_id, proposalId);
  await assertAutomationAccess(user, row.project_id);
  if (row.status === "approving") {
    const recovered = await recoverApprovalClaim(user, row.id);
    if (recovered.kind === "started") {
      return { proposal_id: row.id, run_id: recovered.run_id, status: "started" as const };
    }
    if (recovered.kind === "released") {
      throw conflict("The previous approval did not create a run. Review the refreshed proposal and explicitly approve again.");
    }
    if (recovered.kind === "busy") throw conflict("This proposal is still being approved; refresh after that request completes");
    throw conflict("The previous approval could not be reconciled safely; no run was started");
  }
  if (row.status !== "pending") throw conflict(`This proposal is ${row.status}; it cannot be approved again`);

  const fetched = await fetchTicket(user, row.external_id, row.project_id);
  const freshTicket = fetched.details as TicketDetails;
  const freshHash = ticketFingerprint(freshTicket);
  if (freshHash !== row.content_hash) {
    throw staleProposalConflict(await staleProposal(user, row, freshTicket, "pending"));
  }

  const lockClient = await pool.connect();
  const claimId = randomUUID();
  let approvalLock: { rows: Array<{ locked: boolean }> };
  try {
    approvalLock = await lockClient.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_lock(hashtext($1)) AS locked",
      [approvalLockKey(row.id)],
    );
  } catch (error) {
    lockClient.release();
    throw error;
  }
  if (!approvalLock.rows[0]?.locked) {
    lockClient.release();
    throw conflict("This proposal is already being approved; refresh after that request completes");
  }
  try {
    await inTransaction(async (db) => {
      const current = await db.query<{ ticket_automation: unknown; integration_id: string; provider: TicketProvider }>(
        `SELECT p.ticket_automation, t.id AS integration_id, t.provider
         FROM projects p JOIN ticket_integrations t ON t.project_id = p.id
         WHERE p.id = $1 AND p.org_id = $2 FOR UPDATE OF p, t`,
        [row.project_id, user.org_id],
      );
      const config = normalizedConfig(current.rows[0]?.ticket_automation);
      if (!current.rows[0] || current.rows[0].integration_id !== row.integration_id || current.rows[0].provider !== row.provider || !config.enabled || config.trigger_label.toLocaleLowerCase() !== row.trigger_label.toLocaleLowerCase()) {
        throw conflict("The project's ticket automation settings changed; this proposal cannot be approved");
      }
      const updated = await db.query(
        `UPDATE ticket_automation_proposals
         SET status = 'approving', approved_by_id = $2, reviewed_at = now(), approval_claim_id = $4
         WHERE id = $1 AND org_id = $3 AND status = 'pending'`,
        [row.id, user.id, user.org_id, claimId],
      );
      if (!updated.rowCount) throw conflict("This proposal was already reviewed; refresh the inbox");
      await audit(user.org_id, user.email, "ticket_automation.proposal_approve", {
        proposal_id: row.id, project_id: row.project_id, ticket_id: row.external_id, content_hash: row.content_hash,
      }, db);
    });
    let run: Awaited<ReturnType<typeof startFix>>;
    try {
      // startFix deliberately owns normal budget, project-role, ticket, policy, run, and job checks.
      run = await startFix(user, {
        project_id: row.project_id,
        ticket_id: row.external_id,
        expected_ticket_fingerprint: row.content_hash,
        automation_claim: {
          proposal_id: row.id,
          claim_id: claimId,
          content_hash: row.content_hash,
        },
      });
    } catch (error) {
      if (error instanceof TicketSnapshotChangedError) {
        throw staleProposalConflict(await staleProposal(user, row, error.ticket, "approving", claimId));
      }
      // Known domain failures happen before startFix commits. Unknown failures remain claimed to avoid a second run
      // after an ambiguous commit/process failure; they require operational reconciliation, never automatic retry.
      if (error instanceof AppError) {
        await inTransaction(async (db) => {
          const reset = await db.query(
            `UPDATE ticket_automation_proposals
             SET status = 'pending', approved_by_id = NULL, reviewed_at = NULL, approval_claim_id = NULL
             WHERE id = $1 AND status = 'approving' AND approval_claim_id = $2`,
            [row.id, claimId],
          );
          if (reset.rowCount) {
            await audit(user.org_id, user.email, "ticket_automation.proposal_approval_failed", {
              proposal_id: row.id, project_id: row.project_id, ticket_id: row.external_id, reason: error.message,
            }, db);
          }
        });
      }
      throw error;
    }

    return { proposal_id: row.id, run_id: run.run_id, status: "started" as const };
  } finally {
    try {
      await lockClient.query("SELECT pg_advisory_unlock(hashtext($1))", [approvalLockKey(row.id)]);
    } finally {
      lockClient.release();
    }
  }
}

export async function rejectTicketAutomationProposal(user: AuthenticatedUser, proposalId: string) {
  const row = await proposal(user.org_id, proposalId);
  await assertAutomationAccess(user, row.project_id);
  await inTransaction(async (db) => {
    const current = await db.query<{ status: string }>(
      "SELECT status FROM ticket_automation_proposals WHERE id = $1 AND org_id = $2 FOR UPDATE",
      [row.id, user.org_id],
    );
    const status = current.rows[0]?.status;
    if (status !== "pending" && status !== "approving") {
      throw conflict("Only a pending or still-claimed proposal can be rejected");
    }
    const rejected = await db.query(
      `UPDATE ticket_automation_proposals
       SET status = 'rejected', rejected_by_id = $2, approved_by_id = NULL, reviewed_at = now(), approval_claim_id = NULL
       WHERE id = $1 AND org_id = $3 AND status = $4`,
      [row.id, user.id, user.org_id, status],
    );
    if (!rejected.rowCount) throw conflict("This proposal was already reviewed");
    await audit(user.org_id, user.email, "ticket_automation.proposal_reject", {
      proposal_id: row.id, project_id: row.project_id, ticket_id: row.external_id,
    }, db);
  });
  return { proposal_id: row.id, status: "rejected" as const };
}
