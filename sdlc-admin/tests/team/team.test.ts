import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { pool } from "../../src/db.js";
import { createSession } from "../../src/auth/sessions.js";
import { upsertOAuthUser } from "../../src/auth/identities.js";
import { listSessions, memberActivity } from "../../src/team/activity.js";
import Fastify from "fastify";
import cookie from "@fastify/cookie";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import { authRoutes } from "../../src/routes/auth.js";
import { teamRoutes } from "../../src/routes/team.js";
import { buildApp } from "../../src/main.js";
import { decryptSecret } from "../../src/secrets.js";
import { sha256, signAccessToken } from "../../src/auth/tokens.js";
import type { AuthenticatedUser, UserRole } from "../../src/models.js";
import { listAudit, parseAuditCursor } from "../../src/team/audit-log.js";
import { acceptInvite, acceptMyInvite, createInvite, declineMyInvite, listInvites, listMyInvites, lookupInvite, revokeInvite } from "../../src/team/invites.js";
import { memberChangeProblem, updateMember } from "../../src/team/members.js";
import { createTeam, deleteTeam, listMyTeams, removeMember, resolveActiveTeam, switchTeam } from "../../src/team/teams.js";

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
  const session = await pool.query<{ id: string }>(
    `INSERT INTO auth_sessions (user_id, refresh_token_hash, expires_at, absolute_expires_at, active_org_id)
     VALUES ($1, $2, now() + interval '1 day', now() + interval '1 day', $3) RETURNING id`,
    [result.rows[0].id, randomUUID().replaceAll("-", "").padEnd(64, "0"), orgId],
  );
  return { id: result.rows[0].id, org_id: orgId, email: address, name, role, session_id: session.rows[0].id };
}

const status = (code: number) => (error: unknown) => (error as { statusCode?: number }).statusCode === code;
const tokenOf = (url: string) => new URL(url).searchParams.get("token")!;

let org: string;
let admin: AuthenticatedUser;
let fullApp: ReturnType<typeof buildApp> | undefined;

before(async () => {
  org = await createOrg("Team test");
  admin = await createUser(org, "admin", "super_admin");
});

after(async () => {
  await pool.query("DELETE FROM audit_log WHERE org_id = ANY($1::uuid[]) OR actor LIKE $2", [orgIds, `%-${tag}@team-test.example`]);
  await pool.query("DELETE FROM orgs WHERE id = ANY($1::uuid[])", [orgIds]);
  if (fullApp) await fullApp.close();
  else await pool.end();
});

test("role rules: no self-demotion or self-deactivation, and one active super admin always remains", () => {
  const self = { id: "a", role: "super_admin" as const, is_active: true };
  assert.match(memberChangeProblem("a", self, { role: "developer" }, 2)!, /own role/);
  assert.match(memberChangeProblem("a", self, { is_active: false }, 2)!, /deactivate yourself/);
  assert.equal(memberChangeProblem("a", self, { role: "super_admin", is_active: true }, 1), null);

  const other = { id: "b", role: "super_admin" as const, is_active: true };
  assert.match(memberChangeProblem("a", other, { role: "contributor" }, 1)!, /at least one active super admin/);
  assert.match(memberChangeProblem("a", other, { is_active: false }, 1)!, /at least one active super admin/);
  assert.equal(memberChangeProblem("a", other, { role: "contributor" }, 2), null);
  assert.equal(memberChangeProblem("a", { id: "b", role: "developer", is_active: false }, { is_active: true, role: "super_admin" }, 1), null);
});

test("member updates are team-scoped, enforce the rules and are audited; deactivation applies to this team only", async () => {
  const dev = await createUser(org, "dev", "developer");
  await assert.rejects(updateMember(admin, admin.id, { role: "developer" }), status(409));

  const deactivated = await updateMember(admin, dev.id, { is_active: false });
  assert.equal(deactivated.is_active, false);
  const membership = await pool.query<{ is_active: boolean }>("SELECT is_active FROM team_memberships WHERE org_id = $1 AND user_id = $2", [org, dev.id]);
  assert.equal(membership.rows[0].is_active, false);
  const open = await pool.query("SELECT 1 FROM auth_sessions WHERE user_id = $1 AND revoked_at IS NULL", [dev.id]);
  assert.equal(open.rowCount, 1, "the account stays signed in; only this team's access is paused");

  const promoted = await updateMember(admin, dev.id, { is_active: true, role: "super_admin" });
  assert.deepEqual([promoted.role, promoted.is_active], ["super_admin", true]);
  // With two admins, the second can be demoted again, but then the first is the last one.
  await updateMember(admin, dev.id, { role: "contributor" });
  await assert.rejects(updateMember({ ...dev, role: "super_admin" }, admin.id, { role: "contributor" }), status(409));

  const outsider = await createUser(await createOrg("Elsewhere"), "outsider", "developer");
  await assert.rejects(updateMember(admin, outsider.id, { role: "contributor" }), status(404));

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

test("invite lifecycle: lookup, email match, expiry, revoke and acceptance into an additional team", async () => {
  const invitee = await createUser(await createOrg("Personal"), "invitee", "super_admin");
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
  const again = await createInvite(admin, { email: invitee.email, role: "contributor" });
  assert.equal((await lookupInvite(token)).status, "revoked");
  await assert.rejects(acceptInvite(invitee, token), status(410));
  assert.deepEqual((await listInvites(org)).map((item) => item.id), [again.id]);
  const againToken = tokenOf(again.invite_url);

  const stranger = await createUser(await createOrg("Stranger"), "stranger", "super_admin");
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

  await pool.query("UPDATE users SET email_verified = false WHERE id = $1", [invitee.id]);
  await assert.rejects(acceptInvite(invitee, finalToken), status(403));
  await pool.query("UPDATE users SET email_verified = true WHERE id = $1", [invitee.id]);

  const joined = await acceptInvite(invitee, finalToken);
  assert.deepEqual([joined.org_id, joined.role], [org, "developer"]);
  const moved = await pool.query<{ org_id: string; role: string }>("SELECT org_id, role FROM users WHERE id = $1", [invitee.id]);
  assert.deepEqual(moved.rows[0], { org_id: invitee.org_id, role: "super_admin" }, "invitation acceptance does not change the account's home or other sessions");
  const selected = await pool.query<{ active_org_id: string }>("SELECT active_org_id FROM auth_sessions WHERE id = $1", [invitee.session_id]);
  assert.equal(selected.rows[0].active_org_id, org);
  // Users can belong to several teams: the previous team, its role and its chats are kept.
  const teams = await listMyTeams({ ...invitee, org_id: org, role: "developer" });
  assert.deepEqual(teams.map((team) => [team.id, team.role, team.is_current]).sort(), [[invitee.org_id, "super_admin", false], [org, "developer", true]].sort());
  const chat = await pool.query<{ org_id: string }>("SELECT org_id FROM chat_sessions WHERE id = $1", [session.rows[0].id]);
  assert.equal(chat.rows[0].org_id, invitee.org_id);
  assert.equal((await lookupInvite(finalToken)).status, "accepted");
  await assert.rejects(acceptInvite({ ...invitee, org_id: org }, finalToken), status(410));
  await assert.rejects(createInvite(admin, { email: invitee.email, role: "contributor" }), status(409));
  assert.deepEqual(await listInvites(org), []);
});

test("teams: create, switch, list, and removal moves the user to another team", async () => {
  const owner = await createUser(await createOrg("Owner home"), "owner", "super_admin");
  const created = await createTeam(owner, "  Payments squad ");
  orgIds.push(created.id);
  assert.deepEqual([created.name, created.role, created.is_current, created.member_count], ["Payments squad", "super_admin", true, 1]);
  await assert.rejects(createTeam(owner, "x"), status(400));
  const developerTeam = await createTeam({ ...owner, role: "developer" }, "Independent team");
  orgIds.push(developerTeam.id);
  assert.equal(developerTeam.role, "super_admin");

  const back = await switchTeam({ ...owner, org_id: created.id }, owner.org_id);
  assert.deepEqual(back, { org_id: owner.org_id, role: "super_admin" });
  await assert.rejects(switchTeam(owner, org), status(403));

  // The owner is the team's only super admin, so they cannot be removed.
  const member = await createUser(org, "member", "contributor");
  await assert.rejects(removeMember(admin, admin.id), status(409));
  await removeMember(admin, member.id);
  const fallback = await resolveActiveTeam(member.id);
  assert.notEqual(fallback.org_id, org);
  assert.equal(fallback.role, "super_admin");
  orgIds.push(fallback.org_id);
});

test("incoming invitations follow the account's verified email across teams and never join automatically", async () => {
  const recipient = await createUser(await createOrg("Incoming home"), "incoming-recipient", "contributor");
  const otherAdmin = await createUser(await createOrg("Other inviting team"), "incoming-owner", "super_admin");
  const first = await createInvite(admin, { email: recipient.email.toUpperCase(), role: "developer" });
  const second = await createInvite(otherAdmin, { email: recipient.email, role: "contributor" });
  await createInvite(otherAdmin, { email: email("different-recipient"), role: "developer" });
  const pending = await listMyInvites({ ...recipient, email: admin.email });
  assert.deepEqual(pending.map((item) => item.id).sort(), [first.id, second.id].sort(), "The recipient is resolved from the database, not caller email or active team");
  assert.equal(pending.find((item) => item.id === first.id)?.org_name, `Team test ${tag}`);
  assert.equal(pending.find((item) => item.id === second.id)?.org_id, otherAdmin.org_id);
  assert.ok(pending.every((item) => !("token_hash" in item) && !("invite_url" in item)));
  assert.deepEqual((await listMyTeams(recipient)).map((item) => item.id), [recipient.org_id]);
  await pool.query("UPDATE users SET email_verified = false WHERE id = $1", [recipient.id]);
  await assert.rejects(listMyInvites(recipient), status(403));
  await assert.rejects(acceptMyInvite(recipient, first.id), status(403));
  await assert.rejects(declineMyInvite(recipient, first.id), status(403));
  await pool.query("UPDATE users SET email_verified = true WHERE id = $1", [recipient.id]);
});

test("decline preserves memberships and sessions, invalidates the email link, and permits a fresh invitation", async () => {
  const recipient = await createUser(await createOrg("Decline home"), "decline-recipient", "contributor");
  const outsider = await createUser(await createOrg("Decline outsider"), "decline-outsider", "super_admin");
  const invite = await createInvite(admin, { email: recipient.email, role: "developer" });
  await assert.rejects(acceptMyInvite(outsider, invite.id), status(404));
  await assert.rejects(declineMyInvite(outsider, invite.id), status(404));
  await declineMyInvite(recipient, invite.id);
  assert.deepEqual(await listMyInvites(recipient), []);
  assert.ok(!(await listInvites(org)).some((item) => item.id === invite.id));
  assert.equal((await lookupInvite(tokenOf(invite.invite_url))).status, "declined");
  await assert.rejects(acceptInvite(recipient, tokenOf(invite.invite_url)), status(410));
  await assert.rejects(acceptMyInvite(recipient, invite.id), status(410));
  await assert.rejects(declineMyInvite(recipient, invite.id), status(410));
  assert.deepEqual((await listMyTeams(recipient)).map((item) => item.id), [recipient.org_id]);
  const selected = await pool.query<{ active_org_id: string }>("SELECT active_org_id FROM auth_sessions WHERE id = $1", [recipient.session_id]);
  assert.equal(selected.rows[0].active_org_id, recipient.org_id);

  const fresh = await createInvite(admin, { email: recipient.email, role: "contributor" });
  const otherSession = await pool.query<{ id: string }>(
    `INSERT INTO auth_sessions (user_id, refresh_token_hash, expires_at, absolute_expires_at, active_org_id)
     VALUES ($1, $2, now() + interval '1 day', now() + interval '1 day', $3) RETURNING id`,
    [recipient.id, randomUUID().replaceAll("-", "").padEnd(64, "0"), recipient.org_id],
  );
  const joined = await acceptMyInvite(recipient, fresh.id);
  assert.deepEqual([joined.org_id, joined.role], [org, "contributor"]);
  const teams = await listMyTeams({ ...recipient, org_id: org });
  assert.equal(teams.length, 2);
  assert.ok(teams.some((team) => team.id === recipient.org_id));
  const sessions = await pool.query<{ id: string; active_org_id: string }>(
    "SELECT id, active_org_id FROM auth_sessions WHERE id = ANY($1::uuid[])", [[recipient.session_id, otherSession.rows[0].id]],
  );
  assert.equal(sessions.rows.find((session) => session.id === recipient.session_id)?.active_org_id, org);
  assert.equal(sessions.rows.find((session) => session.id === otherSession.rows[0].id)?.active_org_id, recipient.org_id);
  assert.equal((await lookupInvite(tokenOf(invite.invite_url))).status, "declined", "Reinviting must not overwrite the declined history");
});

test("expired and revoked invitations are not actionable, and concurrent accept/decline has one outcome", async () => {
  const recipient = await createUser(await createOrg("Invitation race home"), "invitation-race", "developer");
  const expired = await createInvite(admin, { email: recipient.email, role: "developer" });
  await pool.query("UPDATE org_invites SET expires_at = now() - interval '1 minute' WHERE id = $1", [expired.id]);
  assert.deepEqual(await listMyInvites(recipient), []);
  await assert.rejects(acceptMyInvite(recipient, expired.id), status(410));
  await assert.rejects(declineMyInvite(recipient, expired.id), status(410));
  const revoked = await createInvite(admin, { email: recipient.email, role: "developer" });
  await revokeInvite(admin, revoked.id);
  assert.deepEqual(await listMyInvites(recipient), []);
  await assert.rejects(acceptMyInvite(recipient, revoked.id), status(410));
  await assert.rejects(declineMyInvite(recipient, revoked.id), status(410));

  const live = await createInvite(admin, { email: recipient.email, role: "developer" });
  const outcomes = await Promise.allSettled([acceptMyInvite(recipient, live.id), declineMyInvite(recipient, live.id)]);
  assert.equal(outcomes.filter((outcome) => outcome.status === "fulfilled").length, 1);
  const rejected = outcomes.find((outcome) => outcome.status === "rejected");
  assert.ok(rejected?.status === "rejected" && status(410)(rejected.reason));
  const info = await lookupInvite(tokenOf(live.invite_url));
  const membership = await pool.query("SELECT 1 FROM team_memberships WHERE org_id = $1 AND user_id = $2", [org, recipient.id]);
  assert.equal(membership.rowCount, info.status === "accepted" ? 1 : 0);
  assert.deepEqual(await listMyInvites(recipient), []);
});

test("the incoming invitation API works for Contributors and returns joined teams without email tokens", async () => {
  fullApp ??= buildApp();
  const recipient = await createUser(await createOrg("Incoming API home"), "incoming-api", "contributor");
  const token = await signAccessToken({ user_id: recipient.id, session_id: recipient.session_id });
  const headers = { authorization: `Bearer ${token.token}` };
  const declined = await createInvite(admin, { email: recipient.email, role: "developer" });
  assert.equal((await fullApp.inject({ method: "GET", url: "/teams/invitations" })).statusCode, 401);
  const pending = await fullApp.inject({ method: "GET", url: "/teams/invitations", headers });
  assert.equal(pending.statusCode, 200, pending.body);
  assert.deepEqual(pending.json().items.map((item: { id: string; org_id: string; org_name: string }) => [item.id, item.org_id, item.org_name]),
    [[declined.id, org, `Team test ${tag}`]]);
  assert.ok(!pending.body.includes("token_hash") && !pending.body.includes("invite_url"));
  const decline = await fullApp.inject({ method: "POST", url: `/teams/invitations/${declined.id}/decline`, headers, payload: {} });
  assert.equal(decline.statusCode, 204, decline.body);
  const lookup = await fullApp.inject({ method: "GET", url: `/team/invites/lookup?token=${encodeURIComponent(tokenOf(declined.invite_url))}` });
  assert.equal(lookup.statusCode, 200, lookup.body);
  assert.equal(lookup.json().status, "declined");
  const fresh = await createInvite(admin, { email: recipient.email, role: "developer" });
  const joined = await fullApp.inject({ method: "POST", url: `/teams/invitations/${fresh.id}/accept`, headers, payload: {} });
  assert.equal(joined.statusCode, 200, joined.body);
  assert.deepEqual(joined.json(), { org_id: org, org_name: `Team test ${tag}`, role: "developer" });
  const memberships = await fullApp.inject({ method: "GET", url: "/teams", headers });
  assert.equal(memberships.statusCode, 200, memberships.body);
  assert.deepEqual(memberships.json().items.map((team: { id: string }) => team.id).sort(), [recipient.org_id, org].sort());
  const me = await fullApp.inject({ method: "GET", url: "/auth/me", headers });
  assert.equal(me.statusCode, 200, me.body);
  assert.equal(me.json().org.id, org);
});

test("Google Workspace accounts get separate personal workspaces rather than automatic domain enrollment", async () => {
  const users = [];
  for (const name of ["google-one", "google-two"]) {
    const identity = await upsertOAuthUser({
      kind: "google", subject: `${name}-${tag}`, email: email(name), name,
      picture: null, hosted_domain: `${tag}.workspace.example`,
    });
    const result = await pool.query<{ org_id: string; personal_owner_id: string; members: number; onboarding_step: string }>(
      `SELECT u.org_id, o.personal_owner_id, u.onboarding_step,
              (SELECT count(*)::int FROM team_memberships WHERE org_id = o.id) AS members
       FROM users u JOIN orgs o ON o.id = u.org_id WHERE u.id = $1`,
      [identity.id],
    );
    orgIds.push(result.rows[0].org_id);
    assert.equal(result.rows[0].personal_owner_id, identity.id);
    assert.equal(result.rows[0].members, 1);
    assert.equal(result.rows[0].onboarding_step, "source");
    users.push(result.rows[0].org_id);
  }
  assert.notEqual(users[0], users[1]);
});

test("fresh dev onboarding creates a team without invitations using the production app", async () => {
  fullApp ??= buildApp();
  const login = await fullApp.inject({
    method: "POST", url: "/auth/dev-login",
    payload: { email: email("fresh-browser") },
  });
  assert.equal(login.statusCode, 200, login.body);
  const { access_token: accessToken, user } = login.json();
  orgIds.push(user.org.id);
  const headers = { authorization: `Bearer ${accessToken}` };
  const progress = await fullApp.inject({ method: "GET", url: "/auth/onboarding", headers });
  assert.deepEqual(progress.json(), { step: "source" });
  const setup = { name: "Browser validation team", request_id: randomUUID(), invitations: [] };
  const created = await fullApp.inject({ method: "POST", url: "/teams", headers, payload: setup });
  assert.equal(created.statusCode, 201, created.body);
  assert.deepEqual(created.json().invitations, []);
  orgIds.push(created.json().id);
  const me = await fullApp.inject({ method: "GET", url: "/auth/me", headers });
  assert.equal(me.statusCode, 200, me.body);
  assert.equal(me.json().org.id, created.json().id);
  const personal = await fullApp.inject({ method: "GET", url: "/teams/personal-projects", headers });
  assert.deepEqual(personal.json(), { items: [] });
  const finished = await fullApp.inject({ method: "PATCH", url: "/auth/onboarding", headers, payload: { step: "complete" } });
  assert.equal(finished.statusCode, 200, finished.body);
});

test("account team creation, personal role labels, session isolation and team-admin audit gates", async () => {
  const home = await createOrg("Session home");
  const owner = await createUser(home, "session-owner", "super_admin");
  const first = await createSession(owner.id, {});
  const second = await createSession(owner.id, {});
  const homeTeam = await pool.query<{ active_org_id: string }>("SELECT active_org_id FROM auth_sessions WHERE id = $1", [first.session_id]);
  orgIds.push(homeTeam.rows[0].active_org_id);
  const devTeam = await createOrg("Developer membership");
  await pool.query("INSERT INTO team_memberships (org_id, user_id, role) VALUES ($1, $2, 'developer')", [devTeam, owner.id]);

  const app = Fastify({ logger: false });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await app.register(cookie);
  await app.register(authRoutes);
  await app.register(teamRoutes);
  const headers = { authorization: `Bearer ${first.access_token}` };
  const otherHeaders = { authorization: `Bearer ${second.access_token}` };
  try {
    const personal = await app.inject({ method: "GET", url: "/auth/me", headers });
    assert.equal(personal.statusCode, 200, personal.body);
    assert.equal(personal.json().account_role, "admin_user");
    assert.equal(personal.json().role_label, "Admin user");
    assert.equal(personal.json().org.is_personal, true);
    assert.equal(personal.json().permissions.create_team, true);
    assert.equal(personal.json().permissions.manage_team, false);
    assert.equal((await app.inject({ method: "GET", url: "/team/audit", headers })).statusCode, 403);
    assert.equal((await app.inject({ method: "GET", url: "/auth/onboarding", headers })).json().step, "complete");
    assert.equal((await app.inject({ method: "PATCH", url: "/auth/onboarding", headers, payload: { step: "jira" } })).json().step, "jira");
    assert.equal((await app.inject({ method: "GET", url: "/auth/onboarding", headers: otherHeaders })).json().step, "jira");
    const deniedInvite = await app.inject({ method: "POST", url: "/team/invites", headers, payload: { email: email("no-personal-invite"), role: "developer" } });
    assert.equal(deniedInvite.statusCode, 403);

    const switched = await app.inject({ method: "POST", url: "/teams/switch", headers, payload: { team_id: devTeam } });
    assert.equal(switched.statusCode, 200, switched.body);
    const selected = await app.inject({ method: "GET", url: "/auth/me", headers });
    assert.equal(selected.json().org.id, devTeam);
    assert.equal(selected.json().role, "developer");
    assert.equal(selected.json().permissions.manage_team, false);
    const requestId = randomUUID();
    const setup = { name: "Retry-safe team", request_id: requestId, invitations: [
      { email: email("setup-dev"), role: "developer" },
      { email: email("setup-admin"), role: "super_admin" },
      { email: email("setup-contributor"), role: "contributor" },
    ] };
    const initial = await app.inject({ method: "POST", url: "/teams", headers, payload: setup });
    assert.equal(initial.statusCode, 201, initial.body);
    orgIds.push(initial.json().id);
    assert.equal(initial.json().invitations.length, 3);
    const firstInvite = initial.json().invitations[0];
    const stored = await pool.query<{ token_ciphertext: string; token_hash: string }>(
      `SELECT c.token_ciphertext, i.token_hash FROM team_creation_invites c
       JOIN org_invites i ON i.id = c.invite_id WHERE c.invite_id = $1`, [firstInvite.id],
    );
    const token = tokenOf(firstInvite.invite_url);
    assert.notEqual(stored.rows[0].token_ciphertext, token);
    assert.equal(decryptSecret(stored.rows[0].token_ciphertext), token);
    assert.equal(stored.rows[0].token_hash, sha256(token));
    const retry = await app.inject({ method: "POST", url: "/teams", headers, payload: setup });
    assert.equal(retry.statusCode, 201, retry.body);
    assert.equal(retry.json().id, initial.json().id);
    assert.deepEqual(retry.json().invitations.map((i: { invite_url: string }) => i.invite_url), initial.json().invitations.map((i: { invite_url: string }) => i.invite_url));
    const mismatch = await app.inject({ method: "POST", url: "/teams", headers, payload: { ...setup, name: "Different name" } });
    assert.equal(mismatch.statusCode, 409);
    const duplicate = await app.inject({ method: "POST", url: "/teams", headers, payload: { ...setup, request_id: randomUUID(), invitations: [setup.invitations[0], setup.invitations[0]] } });
    assert.equal(duplicate.statusCode, 400);
    await app.inject({ method: "POST", url: "/teams/switch", headers, payload: { team_id: devTeam } });
    const untouched = await app.inject({ method: "GET", url: "/auth/me", headers: otherHeaders });
    assert.equal(untouched.json().org.id, homeTeam.rows[0].active_org_id);
    for (const url of ["/team/audit", "/team/activity", "/team/activity/sessions", "/team/activity/prompts"]) {
      assert.equal((await app.inject({ method: "GET", url, headers })).statusCode, 403, url);
    }

    const created = await app.inject({ method: "POST", url: "/teams", headers, payload: { name: "Developer's independent team" } });
    assert.equal(created.statusCode, 201, created.body);
    orgIds.push(created.json().id);
    assert.equal(created.json().role, "super_admin");
    const selectedNew = await app.inject({ method: "GET", url: "/auth/me", headers });
    assert.equal(selectedNew.json().org.id, created.json().id);
    assert.equal(selectedNew.json().role_label, "Super admin");
    await pool.query("INSERT INTO audit_log (org_id, actor, action) VALUES ($1, $2, 'isolation.other_team')", [home, owner.email]);
    const audit = await app.inject({ method: "GET", url: "/team/audit", headers });
    assert.equal(audit.statusCode, 200, audit.body);
    assert.ok(audit.json().items.length);
    assert.ok(audit.json().items.every((item: { action: string }) => item.action !== "isolation.other_team"));
    const stillUntouched = await app.inject({ method: "GET", url: "/auth/me", headers: otherHeaders });
    assert.equal(stillUntouched.json().org.id, homeTeam.rows[0].active_org_id);
    await pool.query("DELETE FROM team_memberships WHERE org_id = $1 AND user_id = $2", [created.json().id, owner.id]);
    const repaired = await app.inject({ method: "GET", url: "/auth/me", headers });
    assert.equal(repaired.json().org.id, homeTeam.rows[0].active_org_id);
    assert.equal(repaired.json().role_label, "Admin user");
    await app.inject({ method: "POST", url: "/teams/switch", headers, payload: { team_id: devTeam } });
    await pool.query("DELETE FROM team_memberships WHERE org_id = $1 AND user_id = $2", [devTeam, owner.id]);
    const refreshed = await app.inject({ method: "POST", url: "/auth/refresh", payload: { refresh_token: first.refresh_token } });
    assert.equal(refreshed.statusCode, 200, refreshed.body);
    assert.equal(refreshed.json().user.org.id, homeTeam.rows[0].active_org_id);
  } finally {
    await app.close();
  }
});

test("team session reports exclude account-wide and other-team sessions and inactive members", async () => {
  const here = await createOrg("Activity here");
  const elsewhere = await createOrg("Activity elsewhere");
  const user = await createUser(here, "activity-user", "developer");
  const session = await createSession(user.id, {});
  const personal = await pool.query<{ active_org_id: string }>("SELECT active_org_id FROM auth_sessions WHERE id = $1", [session.session_id]);
  orgIds.push(personal.rows[0].active_org_id);
  await pool.query("INSERT INTO team_memberships (org_id, user_id, role) VALUES ($1, $2, 'super_admin')", [elsewhere, user.id]);
  await pool.query("INSERT INTO team_session_activity (session_id, org_id, active_seconds) VALUES ($1, $2, 120)", [user.session_id, elsewhere]);
  assert.equal((await listSessions(here, { limit: 50 })).items.length, 0);
  assert.equal((await memberActivity(here, 30))[0].sessions, 0);
  await pool.query("INSERT INTO team_session_activity (session_id, org_id, active_seconds) VALUES ($1, $2, 60)", [session.session_id, here]);
  const listed = await listSessions(here, { limit: 50 });
  assert.equal(listed.items.length, 1);
  assert.equal(listed.items[0].id, session.session_id);
  assert.equal(listed.items[0].duration_minutes, 1);
  assert.equal((await memberActivity(here, 30))[0].sessions, 1);
  await pool.query("UPDATE team_memberships SET is_active = false WHERE org_id = $1 AND user_id = $2", [here, user.id]);
  assert.equal((await listSessions(here, { limit: 50 })).items.length, 0);
});
test("deleting a team needs a super admin and the team name, and keeps members' accounts and connections", async () => {
  const boss = await createUser(await createOrg("Boss home"), "boss", "super_admin");
  const doomed = await createTeam(boss, "Doomed team");
  const helper = await createUser(doomed.id, "helper", "developer");
  await pool.query(
    "INSERT INTO oauth_connections (org_id, user_id, provider, account_id, access_token_ciphertext) VALUES ($1, $2, 'github', 'gh-1', 'x')",
    [doomed.id, helper.id],
  );
  const bossInDoomed = { ...boss, org_id: doomed.id, role: "super_admin" as const };
  await assert.rejects(deleteTeam({ ...helper, role: "developer" }, "Doomed team"), status(403));
  await assert.rejects(deleteTeam(bossInDoomed, "wrong name"), status(400));

  const result = await deleteTeam(bossInDoomed, " doomed TEAM ");
  assert.equal(result.current_team_id, boss.org_id);
  assert.equal((await pool.query("SELECT 1 FROM orgs WHERE id = $1", [doomed.id])).rowCount, 0);
  const helperNow = await pool.query<{ org_id: string; role: string }>("SELECT org_id, role FROM users WHERE id = $1", [helper.id]);
  assert.notEqual(helperNow.rows[0].org_id, doomed.id);
  orgIds.push(helperNow.rows[0].org_id);
  const connection = await pool.query<{ org_id: string }>("SELECT org_id FROM oauth_connections WHERE user_id = $1", [helper.id]);
  assert.equal(connection.rows[0].org_id, helperNow.rows[0].org_id);
});