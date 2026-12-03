import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { listChatSessions, setChatPinned } from "../../src/chat/service.js";
import { pool } from "../../src/db.js";
import type { AuthenticatedUser } from "../../src/models.js";

const tag = randomUUID();
let orgId: string;
let owner: AuthenticatedUser;
let other: AuthenticatedUser;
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
  const sessions = await pool.query<{ id: string }>(
    `INSERT INTO chat_sessions (org_id, user_id, title, updated_at)
     VALUES ($1, $2, 'Older thread', now() - interval '1 day'), ($1, $2, 'Newer thread', now()) RETURNING id`,
    [orgId, owner.id],
  );
  [first, second] = sessions.rows.map((row) => row.id);
});

after(async () => {
  if (orgId) await pool.query("DELETE FROM orgs WHERE id = $1", [orgId]);
  await pool.end();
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
