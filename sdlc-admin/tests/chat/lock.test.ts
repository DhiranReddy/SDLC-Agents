import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after } from "node:test";
import { pool } from "../../src/db.js";
import { tryLockChatSession } from "../../src/chat/lock.js";

const reachable = await pool.query("SELECT 1").then(() => true, () => false);
after(() => pool.end());

test("only one agent turn per conversation holds the advisory lock, across connections", { skip: !reachable && "database not reachable" }, async () => {
  const sessionId = randomUUID();
  const release = await tryLockChatSession(sessionId);
  assert.ok(release, "the first turn gets the lock");
  try {
    assert.equal(await tryLockChatSession(sessionId), null, "a concurrent turn is refused");
    const other = await tryLockChatSession(randomUUID());
    assert.ok(other, "other conversations are not blocked");
    await other();
  } finally {
    await release();
    await release();
  }
  const again = await tryLockChatSession(sessionId);
  assert.ok(again, "the lock is free after release");
  await again();
});
