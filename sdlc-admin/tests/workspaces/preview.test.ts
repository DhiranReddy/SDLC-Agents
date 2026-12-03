import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { seedE2E, type SeedResult } from "../../scripts/e2e-seed.js";
import { createSession } from "../../src/auth/sessions.js";
import { pool } from "../../src/db.js";
import { settings } from "../../src/config.js";
import type { AuthenticatedUser } from "../../src/models.js";
import { git, headSha } from "../../src/repo.js";
import { createUserRequestDetails } from "../../src/tickets/common.js";
import { buildPreviewGateway } from "../../src/workspaces/gateway.js";
import type { BrowserResult, PreviewEngine } from "../../src/workspaces/docker-preview.js";
import { cleanupPreviews, previewLink, previewOrigin, previewStatus, resourcePath, startPreview, stopPreview, verifyPreview } from "../../src/workspaces/service.js";

let fixture: SeedResult;
let user: AuthenticatedUser;
let root: string;
let commit: string;
let runId: string;
const container = "c".repeat(64);
const destroyed: string[] = [];
const previousOrigin = settings.WORKSPACE_PREVIEW_ORIGIN;
const screenshot = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
const browser = (): BrowserResult => ({
  origin: "isolated preview loopback", path: "/",
  viewports: ["desktop", "mobile"].map((name) => ({ name, width: name === "mobile" ? 390 : 1280, height: 800, http_status: 200, console_errors: [], blocked_origins: [], violations: [], horizontal_overflow: false })),
  screenshots: ["desktop.png", "mobile.png"].map((name) => ({ name, data: screenshot })),
});
const runtime: PreviewEngine = {
  unavailableReason: async () => null,
  create: async (source, _config, _input, onCreated) => { assert.equal(await headSha(source), commit); await onCreated(container); return container; },
  destroy: async (id) => { destroyed.push(id); },
  request: async (_id, _previewId, port, resource, method) => {
    assert.equal(port, 3000); assert.ok(resource.startsWith("/")); assert.ok(["GET", "HEAD"].includes(method));
    return { status: 200, type: "text/html", body: Buffer.from("<h1>Isolated application</h1>").toString("base64") };
  },
  verify: async () => browser(),
};
const input = () => ({ approved: true as const, commit_sha: commit, command: "node server.js", port: 3000, ttl_minutes: 5 });
const dependencies = { engine: runtime, repositoryAccess: async () => ({ remote: root }) };
before(async () => {
  settings.WORKSPACE_PREVIEW_ORIGIN = "http://{id}.localhost:8101";
  const tag = randomUUID();
  fixture = await seedE2E({ E2E_EMAIL: `workspace-${tag}@example.test`, E2E_PROJECT: `Workspace ${tag}` });
  const session = await createSession(fixture.user_id, {});
  user = { id: fixture.user_id, org_id: fixture.org_id, email: fixture.email, name: null, role: "super_admin", session_id: session.session_id };
  root = await mkdtemp(path.join(os.tmpdir(), "sdlc-workspace-test-"));
  await git(["init", "--initial-branch=main"], root);
  await git(["config", "user.name", "Workspace Test"], root);
  await git(["config", "user.email", "workspace@example.test"], root);
  await writeFile(path.join(root, "server.js"), "console.log('isolated fixture');\n");
  await git(["add", "--all"], root); await git(["commit", "-m", "Create preview fixture"], root);
  commit = await headSha(root);
  const ticket = createUserRequestDetails({ title: "Preview fixture", description: "Verify private preview boundaries", kind: "feature" }, "PREVIEW-1");
  runId = (await pool.query<{ id: string }>(
    `INSERT INTO agent_runs(org_id,project_id,requested_by_id,status,ticket_snapshot,base_branch,branch,commit_sha)
     VALUES($1,$2,$3,'ready_for_test',$4,'main','feature/preview',$5) RETURNING id`,
    [fixture.org_id, fixture.project_id, fixture.user_id, JSON.stringify(ticket), commit])).rows[0].id;
});
after(async () => {
  settings.WORKSPACE_PREVIEW_ORIGIN = previousOrigin;
  if (root) await rm(root, { recursive: true, force: true });
  if (fixture) { await pool.query("DELETE FROM audit_log WHERE org_id=$1", [fixture.org_id]); await pool.query("DELETE FROM orgs WHERE id=$1", [fixture.org_id]); }
  await pool.end();
});
test("preview origin and paths cannot become arbitrary hosts or malformed request targets", () => {
  assert.match(previewOrigin(randomUUID(), "http://{id}.localhost:8101"), /^http:\/\/.+\.localhost:8101$/);
  assert.throws(() => previewOrigin(randomUUID(), "https://example.test/{id}"), /unique/);
  for (const resource of ["https://example.test", "//example.test", "/%2fexample.test", "/%0dheader", "/bad\\path", "/%xx"]) assert.throws(() => resourcePath(resource));
  assert.equal(resourcePath("/assets/app.js?v=1"), "/assets/app.js?v=1");
});
test("preview start is explicit, exact-commit and role fenced; missing Docker never becomes success", async () => {
  await assert.rejects(startPreview(user, runId, { ...input(), approved: false }, dependencies));
  await assert.rejects(startPreview(user, runId, { ...input(), commit_sha: "f".repeat(40) }, dependencies), /published commit/);
  await assert.rejects(previewStatus({ ...user, org_id: randomUUID() }, runId, runtime), /not found/);
  await pool.query("UPDATE team_memberships SET role='contributor' WHERE user_id=$1 AND org_id=$2", [user.id, user.org_id]);
  try { await assert.rejects(startPreview(user, runId, input(), dependencies), /push permission/); }
  finally { await pool.query("UPDATE team_memberships SET role='super_admin' WHERE user_id=$1 AND org_id=$2", [user.id, user.org_id]); }
  await assert.rejects(startPreview(user, runId, input(), { ...dependencies, engine: { ...runtime, unavailableReason: async () => "Docker is unavailable" } }), /never simulated/);
  assert.equal((await previewStatus(user, runId, runtime)).current, null);
});
test("private grants are single-use, session-bound, host-bound, read-only and immediately revocable", async () => {
  const preview = await startPreview(user, runId, input(), dependencies);
  await assert.rejects(startPreview(user, runId, input(), dependencies), /existing preview/);
  const link = await previewLink(user, runId, preview.id);
  const url = new URL(link.url);
  const gateway = buildPreviewGateway(runtime);
  try {
    const headers = { host: url.host };
    assert.equal((await gateway.inject({ url: "/", headers })).statusCode, 403);
    const redeemed = await gateway.inject({ url: url.pathname + url.search, headers });
    assert.equal(redeemed.statusCode, 303);
    assert.match(String(redeemed.headers["set-cookie"]), /HttpOnly/);
    assert.equal((await gateway.inject({ url: url.pathname + url.search, headers })).statusCode, 403);
    const cookie = String(redeemed.headers["set-cookie"]).split(";")[0];
    const page = await gateway.inject({ url: "/", headers: { ...headers, cookie } });
    assert.equal(page.statusCode, 200); assert.match(page.body, /Isolated application/);
    assert.match(page.headers["content-security-policy"] ?? "", /form-action 'none'/);
    assert.equal((await gateway.inject({ method: "POST", url: "/", headers: { ...headers, cookie } })).statusCode, 405);
    assert.equal((await gateway.inject({ url: "/", headers: { host: "wrong.localhost:8101", cookie } })).statusCode, 404);
    await pool.query("UPDATE auth_sessions SET revoked_at=now() WHERE id=$1", [user.session_id]);
    assert.equal((await gateway.inject({ url: "/", headers: { ...headers, cookie } })).statusCode, 403);
    await pool.query("UPDATE auth_sessions SET revoked_at=NULL WHERE id=$1", [user.session_id]);
    await pool.query("UPDATE agent_runs SET commit_sha=$2 WHERE id=$1", [runId, "f".repeat(40)]);
    assert.equal((await gateway.inject({ url: "/", headers: { ...headers, cookie } })).statusCode, 403);
    await pool.query("UPDATE agent_runs SET commit_sha=$2 WHERE id=$1", [runId, commit]);
    await stopPreview(user, runId, preview.id, runtime);
    assert.equal((await gateway.inject({ url: "/", headers: { ...headers, cookie } })).statusCode, 403);
  } finally { await gateway.close(); }
});
test("browser checks store actual-result artifacts and failures cannot report a pass", async () => {
  const preview = await startPreview(user, runId, input(), dependencies);
  const result = await verifyPreview(user, runId, preview.id, { approved: true, path: "/" }, runtime);
  assert.equal(result.passed, true); assert.equal(result.artifacts.length, 3);
  const failing: PreviewEngine = { ...runtime, verify: async () => {
    const report = browser(); report.viewports[0].console_errors.push("Fixture application failed"); return report;
  } };
  assert.equal((await verifyPreview(user, runId, preview.id, { approved: true }, failing)).passed, false);
  await assert.rejects(verifyPreview(user, runId, preview.id, { approved: true, path: "//external.test" }, runtime));
  await stopPreview(user, runId, preview.id, runtime);
});
test("a stopped in-flight creation is fenced and expired previews revoke access and clean only owned containers", async () => {
  let release!: () => void;
  let created!: () => void;
  const reached = new Promise<void>((resolve) => { created = resolve; });
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const delayed: PreviewEngine = { ...runtime, create: async (_root, _config, _input, onCreated) => {
    await onCreated(container); created(); await pending; return container;
  } };
  const starting = startPreview(user, runId, input(), { ...dependencies, engine: delayed });
  const rejected = assert.rejects(starting, /stopped/);
  await reached;
  const active = (await previewStatus(user, runId, runtime)).current!;
  await stopPreview(user, runId, active.id, runtime);
  release(); await rejected;
  const preview = await startPreview(user, runId, input(), dependencies);
  await pool.query("UPDATE workspace_previews SET expires_at=now()-interval '1 second' WHERE id=$1", [preview.id]);
  await cleanupPreviews(runtime);
  assert.equal((await previewStatus(user, runId, runtime)).current?.status, "expired");
  assert.ok(destroyed.includes(container));
});
