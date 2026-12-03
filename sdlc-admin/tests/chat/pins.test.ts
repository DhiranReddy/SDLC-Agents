import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import {
  chatUpdates, decidePlan, deleteAttachment, deleteChatSession, getAttachment,
  listChatSessions, listMessages, setChatPinned, startTurn, uploadAttachment,
} from "../../src/chat/service.js";
import { pool } from "../../src/db.js";
import type { AuthenticatedUser } from "../../src/models.js";

const tag = randomUUID();
let orgId: string;
let owner: AuthenticatedUser;
let other: AuthenticatedUser;
let admin: AuthenticatedUser;
let otherOrgId: string;
let first: string;
let second: string;

before(async () => {
  orgId = (await pool.query<{ id: string }>("INSERT INTO orgs (name) VALUES ($1) RETURNING id", [`Pins ${tag}`])).rows[0].id;
  const users = await pool.query<{ id: string; email: string }>(
    "INSERT INTO users (org_id, email, google_sub) VALUES ($1, $2, $4), ($1, $3, $5) RETURNING id, email",
    [orgId, `pin-a-${tag}@example.test`, `pin-b-${tag}@example.test`, `pin-a-${tag}`, `pin-b-${tag}`],
  );
  const makeUser = (index: number): AuthenticatedUser => ({
    id: users.rows[index].id, email: users.rows[index].email, org_id: orgId, role: "developer", name: null, session_id: randomUUID(),
  });
  owner = makeUser(0);
  other = makeUser(1);
  const adminRow = await pool.query<{ id: string; email: string }>(
    "INSERT INTO users (org_id, email, role, password_hash) VALUES ($1, $2, 'super_admin', 'test') RETURNING id, email",
    [orgId, `pin-admin-${tag}@example.test`],
  );
  admin = { ...owner, id: adminRow.rows[0].id, email: adminRow.rows[0].email, role: "super_admin" };
  otherOrgId = (await pool.query<{ id: string }>("INSERT INTO orgs (name) VALUES ($1) RETURNING id", [`Other pins ${tag}`])).rows[0].id;
  await pool.query("INSERT INTO team_memberships (org_id, user_id, role) VALUES ($1, $2, 'super_admin')", [otherOrgId, owner.id]);
  const sessions = await pool.query<{ id: string }>(
    `INSERT INTO chat_sessions (org_id, user_id, title, updated_at)
     VALUES ($1, $2, 'Older thread', now() - interval '1 day'), ($1, $2, 'Newer thread', now()) RETURNING id`,
    [orgId, owner.id],
  );
  [first, second] = sessions.rows.map((row) => row.id);
});

after(async () => {
  if (orgId) await pool.query("DELETE FROM orgs WHERE id = $1", [orgId]);
  if (otherOrgId) await pool.query("DELETE FROM orgs WHERE id = $1", [otherOrgId]);
  await pool.end();
});

test("team superadmins may read teammates' chats and sent attachments, but cannot mutate them", async () => {
  const listed = await listChatSessions(admin);
  assert.equal(listed.length, 2);
  assert.ok(listed.every((session) => session.is_read_only && session.user_id === owner.id));
  const message = await pool.query<{ id: string }>(
    "INSERT INTO chat_messages (session_id, role, content) VALUES ($1, 'user', 'Private team prompt') RETURNING id",
    [first],
  );
  assert.equal((await listMessages(admin, first))[0].content, "Private team prompt");
  assert.equal((await chatUpdates(admin, first, 0, 0)).messages[0].content, "Private team prompt");
  const file = await pool.query<{ id: string }>(
    `INSERT INTO chat_attachments (session_id, uploaded_by_id, message_id, file_name, mime_type, size_bytes, content)
     VALUES ($1, $2, $3, 'note.txt', 'text/plain', 5, $4),
            ($1, $2, NULL, 'pending.txt', 'text/plain', 5, $4) RETURNING id`,
    [first, owner.id, message.rows[0].id, Buffer.from("hello")],
  );
  assert.equal((await getAttachment(admin, file.rows[0].id)).content.toString(), "hello");
  await assert.rejects(getAttachment(admin, file.rows[1].id), /Attachment not found/);
  await assert.rejects(setChatPinned(admin, first, true), /Chat session not found/);
  await assert.rejects(deleteChatSession(admin, first), /Chat session not found/);
  await assert.rejects(startTurn(admin, first, "Do not execute"), /Chat session not found/);
  await assert.rejects(decidePlan(admin, first, Number(message.rows[0].id), "approve"), /Chat session not found/);
  await assert.rejects(uploadAttachment(admin, first, { file_name: "x.txt", mime_type: "text/plain", data_base64: "aGVsbG8=" }), /Chat session not found/);
  await assert.rejects(deleteAttachment(admin, file.rows[1].id), /Attachment not found/);
});

test("chat reads, writes, attachments and updates require the selected team's active membership", async () => {
  const selectedElsewhere = { ...owner, org_id: otherOrgId, role: "super_admin" as const };
  assert.deepEqual(await listChatSessions(selectedElsewhere), []);
  await assert.rejects(listMessages(selectedElsewhere, first), /Chat session not found/);
  await assert.rejects(startTurn(selectedElsewhere, first, "Do not execute"), /Chat session not found/);
  await assert.rejects(chatUpdates(selectedElsewhere, first, 0, 0), /Chat session not found/);
  await assert.rejects(setChatPinned(selectedElsewhere, first, true), /Chat session not found/);
  const files = await pool.query<{ id: string }>("SELECT id FROM chat_attachments WHERE session_id = $1", [first]);
  assert.ok(files.rows.length);
  for (const file of files.rows) {
    await assert.rejects(getAttachment(selectedElsewhere, file.id), /Attachment not found/);
    await assert.rejects(getAttachment(other, file.id), /Attachment not found/);
  }
  await pool.query("UPDATE team_memberships SET is_active = false WHERE org_id = $1 AND user_id = $2", [orgId, owner.id]);
  assert.deepEqual(await listChatSessions(owner), []);
  await assert.rejects(listMessages(owner, first), /Chat session not found/);
  await assert.rejects(deleteChatSession(owner, first), /Chat session not found/);
  await assert.rejects(chatUpdates(owner, first, 0, 0), /Chat session not found/);
  await pool.query("UPDATE team_memberships SET is_active = true WHERE org_id = $1 AND user_id = $2", [orgId, owner.id]);
});

test("pins are private, persistent, ordered first, and can be removed", async () => {
  const original = await listChatSessions(owner);
  assert.deepEqual(original.map((session) => session.id), [second, first]);
  const pinned = await setChatPinned(owner, first, true);
  assert.equal(pinned.is_pinned, true);
  assert.equal(pinned.updated_at, original[1].updated_at);
  assert.deepEqual((await listChatSessions(owner)).map((session) => session.id), [first, second]);
  assert.deepEqual((await listChatSessions(owner, "Older")).map((session) => session.id), [first]);
  assert.deepEqual(await listChatSessions(other), []);
  await assert.rejects(setChatPinned(other, first, false), /Chat session not found/);
  assert.equal((await listChatSessions(owner))[0].is_pinned, true);
  await setChatPinned(owner, first, false);
  assert.deepEqual((await listChatSessions(owner)).map((session) => session.id), [second, first]);
});
