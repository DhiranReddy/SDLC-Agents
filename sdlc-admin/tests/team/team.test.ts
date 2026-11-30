import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { pool } from "../../src/db.js";
import type { AuthenticatedUser, UserRole } from "../../src/models.js";
import { listAudit, parseAuditCursor } from "../../src/team/audit-log.js";
import { acceptInvite, createInvite, listInvites, lookupInvite, revokeInvite } from "../../src/team/invites.js";
import { memberChangeProblem, updateMember } from "../../src/team/members.js";

const tag = randomUUID().slice(0, 8);
const email = (name: string) => `${name}-${tag}@team-test.example`;
const orgIds: string[] = [];

async function createOrg(name: string): Promise<string> {
  const result = await pool.query<{ id: string }>("INSERT INTO orgs (name) VALUES ($1) RETURNING id", [`${name} ${tag}`]);
  orgIds.push(result.rows[0].id);
  return result.rows[0].id;
}

async function createUser(orgId: string, name: string, role: UserRole, verified = true): Promise<AuthenticatedUser> {
  const address = email(name);
  const result = await pool.query<{ id: string }>(
    "INSERT INTO users (org_id, email, name, role, password_hash, email_verified) VALUES ($1, $2, $3, $4, 'test', $5) RETURNING id",
    [orgId, address, name, role, verified],
  );
  return { id: result.rows[0].id, org_id: orgId, email: address, name, role, session_id: randomUUID() };
}

const status = (code: number) => (error: unknown) => (error as { statusCode?: number }).statusCode === code;
const tokenOf = (url: string) => new URL(url).searchParams.get("token")!;

let org: string;
let admin: AuthenticatedUser;

before(async () => {
  org = await createOrg("Team test");
  admin = await createUser(org, "admin", "org_admin");
});

after(async () => {
  await pool.query("DELETE FROM audit_log WHERE org_id = ANY($1::uuid[]) OR actor LIKE $2", [orgIds, `%-${tag}@team-test.example`]);
  await pool.query("DELETE FROM orgs WHERE id = ANY($1::uuid[])", [orgIds]);
  await pool.end();
});

test("role rules: no self-demotion or self-deactivation, and one active org admin always remains", () => {
  const self = { id: "a", role: "org_admin" as const, is_active: true };
  assert.match(memberChangeProblem("a", self, { role: "developer" }, 2)!, /own role/);
  assert.match(memberChangeProblem("a", self, { is_active: false }, 2)!, /deactivate your own/);
  assert.equal(memberChangeProblem("a", self, { role: "org_admin", is_active: true }, 1), null);

  const other = { id: "b", role: "org_admin" as const, is_active: true };
  assert.match(memberChangeProblem("a", other, { role: "viewer" }, 1)!, /at least one active org admin/);
  assert.match(memberChangeProblem("a", other, { is_active: false }, 1)!, /at least one active org admin/);
  assert.equal(memberChangeProblem("a", other, { role: "viewer" }, 2), null);
  assert.equal(memberChangeProblem("a", { id: "b", role: "developer", is_active: false }, { is_active: true, role: "org_admin" }, 1), null);
});

test("member updates are org-scoped, enforce the rules, revoke sessions on deactivation and are audited", async () => {
  const dev = await createUser(org, "dev", "developer");
  await pool.query(
    "INSERT INTO auth_sessions (user_id, refresh_token_hash, expires_at, absolute_expires_at) VALUES ($1, $2, now() + interval '1 day', now() + interval '1 day')",
    [dev.id, randomUUID().replaceAll("-", "").padEnd(64, "0")],
  );
  await assert.rejects(updateMember(admin, admin.id, { role: "developer" }), status(409));

  const deactivated = await updateMember(admin, dev.id, { is_active: false });
  assert.equal(deactivated.is_active, false);
  const open = await pool.query("SELECT 1 FROM auth_sessions WHERE user_id = $1 AND revoked_at IS NULL", [dev.id]);
  assert.equal(open.rowCount, 0);

  const promoted = await updateMember(admin, dev.id, { is_active: true, role: "org_admin" });
  assert.deepEqual([promoted.role, promoted.is_active], ["org_admin", true]);
  // With two admins, the second can be demoted again, but then the first is the last one.
  await updateMember(admin, dev.id, { role: "viewer" });
  await assert.rejects(updateMember({ ...dev, role: "org_admin" }, admin.id, { role: "viewer" }), status(409));

  const outsider = await createUser(await createOrg("Elsewhere"), "outsider", "developer");
  await assert.rejects(updateMember(admin, outsider.id, { role: "viewer" }), status(404));

  const log = await listAudit(org, { limit: 10, action: "team" });
  assert.deepEqual(
    log.items.map((item) => item.action).sort(),
    ["team.member_deactivate", "team.member_reactivate", "team.member_role_change", "team.member_role_change"],
  );
  assert.equal(log.items[0].actor_name, "admin");
  assert.equal(log.items.at(-1)?.action, "team.member_deactivate");
});

test("audit log pages newest first without skipping entries written in the same transaction", async () => {
  const pageOne = await listAudit(org, { limit: 3 });
  assert.equal(pageOne.items.length, 3);
  assert.ok(pageOne.next_before && parseAuditCursor(pageOne.next_before));
  const pageTwo = await listAudit(org, { limit: 50, before: pageOne.next_before });
  const all = await listAudit(org, { limit: 50 });
  assert.deepEqual([...pageOne.items, ...pageTwo.items].map((item) => item.id), all.items.map((item) => item.id));
  assert.equal(pageTwo.next_before, null);
});

test("invite lifecycle: lookup, email match, expiry, revoke, non-empty org rejection and acceptance", async () => {
  const invitee = await createUser(await createOrg("Personal"), "invitee", "org_admin");
  const session = await pool.query<{ id: string }>("INSERT INTO chat_sessions (org_id, user_id) VALUES ($1, $2) RETURNING id", [invitee.org_id, invitee.id]);

  const invite = await createInvite(admin, { email: invitee.email.toUpperCase(), role: "developer" });
  assert.equal(invite.email, invitee.email);
  assert.match(invite.invite_url, /\/invite\?token=/);
  const token = tokenOf(invite.invite_url);
  const stored = await pool.query("SELECT 1 FROM org_invites WHERE token_hash = $1", [token]);
  assert.equal(stored.rowCount, 0, "only the hash is stored");

  const info = await lookupInvite(token);
  assert.deepEqual([info.org_name, info.inviter?.email, info.role, info.status, info.expired], [`Team test ${tag}`, admin.email, "developer", "pending", false]);
  await assert.rejects(lookupInvite("not-a-real-token-at-all"), status(404));

  // Re-inviting replaces the old link.
  const again = await createInvite(admin, { email: invitee.email, role: "viewer" });
  assert.equal((await lookupInvite(token)).status, "revoked");
  await assert.rejects(acceptInvite(invitee, token), status(410));
  assert.deepEqual((await listInvites(org)).map((item) => item.id), [again.id]);
  const againToken = tokenOf(again.invite_url);

  const stranger = await createUser(await createOrg("Stranger"), "stranger", "org_admin");
  await assert.rejects(acceptInvite(stranger, againToken), status(403));

  await pool.query("UPDATE org_invites SET expires_at = now() - interval '1 minute' WHERE id = $1", [again.id]);
  assert.equal((await lookupInvite(againToken)).expired, true);
  await assert.rejects(acceptInvite(invitee, againToken), status(410));

  const third = await createInvite(admin, { email: invitee.email, role: "developer" });
  await revokeInvite(admin, third.id);
  await assert.rejects(acceptInvite(invitee, tokenOf(third.invite_url)), status(410));
  await assert.rejects(revokeInvite(admin, third.id), status(404));

  const final = await createInvite(admin, { email: invitee.email, role: "developer" });
  const finalToken = tokenOf(final.invite_url);
  const teammate = await createUser(invitee.org_id, "teammate", "developer");
  await assert.rejects(acceptInvite(invitee, finalToken), (error: unknown) => status(409)(error) && /1 other member/.test(String(error)));
  await pool.query("DELETE FROM users WHERE id = $1", [teammate.id]);
  await pool.query("INSERT INTO projects (org_id, name, default_branch, run_config) VALUES ($1, 'Busy', 'main', '{}')", [invitee.org_id]);
  await assert.rejects(acceptInvite(invitee, finalToken), (error: unknown) => status(409)(error) && /1 project/.test(String(error)));
  await pool.query("DELETE FROM projects WHERE org_id = $1", [invitee.org_id]);

  await pool.query("UPDATE users SET email_verified = false WHERE id = $1", [invitee.id]);
  await assert.rejects(acceptInvite(invitee, finalToken), status(403));
  await pool.query("UPDATE users SET email_verified = true WHERE id = $1", [invitee.id]);

  const joined = await acceptInvite(invitee, finalToken);
  assert.deepEqual([joined.org_id, joined.role], [org, "developer"]);
  const moved = await pool.query<{ org_id: string; role: string }>("SELECT org_id, role FROM users WHERE id = $1", [invitee.id]);
  assert.deepEqual(moved.rows[0], { org_id: org, role: "developer" });
  const oldOrg = await pool.query("SELECT 1 FROM orgs WHERE id = $1", [invitee.org_id]);
  assert.equal(oldOrg.rowCount, 0);
  const chat = await pool.query<{ org_id: string }>("SELECT org_id FROM chat_sessions WHERE id = $1", [session.rows[0].id]);
  assert.equal(chat.rows[0].org_id, org);
  assert.equal((await lookupInvite(finalToken)).status, "accepted");
  await assert.rejects(acceptInvite({ ...invitee, org_id: org }, finalToken), status(410));
  await assert.rejects(createInvite(admin, { email: invitee.email, role: "viewer" }), status(409));
  assert.deepEqual(await listInvites(org), []);
});
