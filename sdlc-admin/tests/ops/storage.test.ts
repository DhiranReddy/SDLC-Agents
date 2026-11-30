import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import { after, before, test } from "node:test";
import { deleteAttachment, getAttachment, uploadAttachment } from "../../src/chat/service.js";
import { pool } from "../../src/db.js";
import type { AuthenticatedUser } from "../../src/models.js";
import { AzureBlobStorage, LocalDiskStorage, setStorage } from "../../src/storage/index.js";
import { removeQueuedBlobs } from "../../src/storage/deletions.js";

const tag = randomUUID().slice(0, 8);
const dir = path.resolve("data", `test-storage-${tag}`);
const disk = new LocalDiskStorage(dir);
let org: string;
let user: AuthenticatedUser;
let session: string;

before(async () => {
  setStorage(disk);
  org = (await pool.query<{ id: string }>("INSERT INTO orgs (name) VALUES ($1) RETURNING id", [`Storage test ${tag}`])).rows[0].id;
  const email = `storage-${tag}@storage-test.example`;
  const created = await pool.query<{ id: string }>(
    "INSERT INTO users (org_id, email, name, role, password_hash) VALUES ($1, $2, 'S', 'developer', 'test') RETURNING id",
    [org, email],
  );
  user = { id: created.rows[0].id, org_id: org, email, name: "S", role: "developer", session_id: randomUUID() };
  session = (await pool.query<{ id: string }>("INSERT INTO chat_sessions (org_id, user_id) VALUES ($1, $2) RETURNING id", [org, user.id])).rows[0].id;
});

after(async () => {
  await pool.query("DELETE FROM orgs WHERE id = $1", [org]);
  await pool.query("DELETE FROM storage_deletions WHERE storage_key LIKE $1", [`chat/${session}/%`]);
  await pool.end();
  setStorage(null);
  await rm(dir, { recursive: true, force: true });
});

test("local disk storage round-trips blobs and refuses keys that escape its directory", async () => {
  await disk.put("a/b/c.txt", Buffer.from("hello"), "text/plain");
  assert.equal((await disk.get("a/b/c.txt")).toString(), "hello");
  await disk.delete("a/b/c.txt");
  await disk.delete("a/b/c.txt");
  await assert.rejects(disk.get("a/b/c.txt"));
  for (const key of ["../x", "a/../../x", "/abs", "a//b", "a\\b", ""]) {
    await assert.rejects(disk.put(key, Buffer.from("x"), "text/plain"), /invalid storage key/, key);
  }
});

test("azure blob storage uses the container SAS URL with the blob REST API", async () => {
  const calls: Array<{ url: string; method: string; headers: Record<string, string> }> = [];
  const fake = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method ?? "GET", headers: init?.headers as Record<string, string> });
    if (init?.method === "GET") return new Response("blob-bytes");
    if (init?.method === "DELETE") return new Response(null, { status: 404 });
    return new Response(null, { status: 201 });
  }) as typeof fetch;
  const azure = new AzureBlobStorage("https://acct.blob.core.windows.net/attachments?sv=2023&sp=rcwd&sig=abc", fake);
  await azure.put("chat/s1/f1", Buffer.from("x"), "text/plain");
  assert.equal((await azure.get("chat/s1/f1")).toString(), "blob-bytes");
  await azure.delete("chat/s1/f1");
  assert.equal(calls[0].url, "https://acct.blob.core.windows.net/attachments/chat/s1/f1?sv=2023&sp=rcwd&sig=abc");
  assert.deepEqual(calls.map((call) => call.method), ["PUT", "GET", "DELETE"]);
  assert.equal(calls[0].headers["x-ms-blob-type"], "BlockBlob");
});

test("new attachments are stored as blobs, legacy rows are read from Postgres, deletes remove the blob", async () => {
  const uploaded = await uploadAttachment(user, session, { file_name: "notes.txt", mime_type: "text/plain", data_base64: Buffer.from("stored in blob").toString("base64") });
  const row = await pool.query<{ content: Buffer | null; storage_key: string | null }>("SELECT content, storage_key FROM chat_attachments WHERE id = $1", [uploaded.id]);
  assert.equal(row.rows[0].content, null);
  const key = row.rows[0].storage_key ?? "";
  assert.ok(key.startsWith(`chat/${session}/`));
  assert.ok(existsSync(path.join(dir, ...key.split("/"))));
  assert.equal((await getAttachment(user, uploaded.id)).content.toString(), "stored in blob");

  const legacy = await pool.query<{ id: string }>(
    `INSERT INTO chat_attachments (session_id, uploaded_by_id, file_name, mime_type, size_bytes, content)
     VALUES ($1, $2, 'old.txt', 'text/plain', 6, $3) RETURNING id`,
    [session, user.id, Buffer.from("in row")],
  );
  const old = await getAttachment(user, legacy.rows[0].id);
  assert.equal(old.content.toString(), "in row");
  assert.equal("storage_key" in old, false);

  await deleteAttachment(user, uploaded.id);
  assert.equal(existsSync(path.join(dir, ...key.split("/"))), false);
  assert.equal((await pool.query("SELECT 1 FROM storage_deletions WHERE storage_key = $1", [key])).rowCount, 0);
  await deleteAttachment(user, legacy.rows[0].id);
});

test("blobs of rows removed by cascade are queued and cleaned up", async () => {
  const other = (await pool.query<{ id: string }>("INSERT INTO chat_sessions (org_id, user_id) VALUES ($1, $2) RETURNING id", [org, user.id])).rows[0].id;
  const uploaded = await uploadAttachment(user, other, { file_name: "a.json", mime_type: "application/json", data_base64: Buffer.from("{}").toString("base64") });
  const key = (await pool.query<{ storage_key: string }>("SELECT storage_key FROM chat_attachments WHERE id = $1", [uploaded.id])).rows[0].storage_key;
  await pool.query("DELETE FROM chat_sessions WHERE id = $1", [other]);
  assert.equal((await pool.query("SELECT 1 FROM storage_deletions WHERE storage_key = $1", [key])).rowCount, 1);
  assert.equal(await removeQueuedBlobs([key]), 1);
  assert.equal(existsSync(path.join(dir, ...key.split("/"))), false);
  assert.equal((await pool.query("SELECT 1 FROM storage_deletions WHERE storage_key = $1", [key])).rowCount, 0);
});
