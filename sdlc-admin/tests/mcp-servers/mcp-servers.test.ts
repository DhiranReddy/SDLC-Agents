import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { McpToolbox, ok, remoteToolName } from "../../src/agent/toolbox.js";
import { pool } from "../../src/db.js";
import { createMcpServer, deleteMcpServer, listMcpServers, openHeaders, testMcpServer, updateMcpServer } from "../../src/mcp-servers/service.js";
import { checkHeaders, checkServerName, checkServerUrl, isPrivateAddress } from "../../src/mcp-servers/validation.js";
import type { AuthenticatedUser } from "../../src/models.js";

const SECRET = `sk-test-${randomUUID()}`;

function issueServer(): McpServer {
  const server = new McpServer({ name: "issues", version: "1.0.0" });
  server.registerTool("get.issue", { description: "Fetch an issue", inputSchema: { id: z.string() } }, async ({ id }) => ok(`issue ${id}: crash on login`));
  server.registerTool("whoami", { description: "Caller" }, async () => ok("bot"));
  return server;
}

/** A real Streamable HTTP MCP server on a random localhost port that requires a bearer header. */
async function startHttpMcp(): Promise<{ url: string; server: Server }> {
  const server = createServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${SECRET}`) {
      res.writeHead(401).end("unauthorized");
      return;
    }
    const mcp = issueServer();
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void mcp.close();
    });
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    await mcp.connect(transport);
    await transport.handleRequest(req, res, chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : undefined);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, server };
}

/** Accepts connections and never answers. */
async function startDeadServer(): Promise<{ url: string; server: Server }> {
  const server = createServer(() => undefined);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, server };
}

let live: { url: string; server: Server };
let dead: { url: string; server: Server };

before(async () => {
  live = await startHttpMcp();
  dead = await startDeadServer();
});

after(async () => {
  dead.server.closeAllConnections();
  for (const item of [live, dead]) await new Promise((resolve) => item.server.close(resolve));
});

test("server names must be short lowercase prefixes", () => {
  for (const name of ["sentry", "dd", "my-tool-2", "a".repeat(40)]) assert.equal(checkServerName(name), name);
  for (const name of ["a", "Sentry", "-x", "my_tool", "a".repeat(41), "sentry server", "x.y"]) assert.throws(() => checkServerName(name), /Name must/);
});

test("server URLs must be https and may not target internal addresses outside development", async () => {
  const resolveTo = (...addresses: string[]) => async () => addresses;
  assert.equal((await checkServerUrl("http://localhost:4000/mcp", "development")).host, "localhost:4000");
  assert.ok(await checkServerUrl("http://127.0.0.1:4000/mcp", "development"));
  assert.ok(await checkServerUrl("https://10.1.2.3/mcp", "development"), "development allows private targets");
  await assert.rejects(checkServerUrl("http://example.com/mcp", "development"), /https/);
  await assert.rejects(checkServerUrl("http://localhost/mcp", "production"), /https/);
  await assert.rejects(checkServerUrl("ftp://example.com", "production"), /https/);
  await assert.rejects(checkServerUrl("not a url", "production"), /not valid/);
  await assert.rejects(checkServerUrl("https://user:pw@example.com/mcp", "production"), /headers/);

  assert.ok(await checkServerUrl("https://mcp.example.com/mcp", "production", resolveTo("93.184.216.34")));
  for (const target of ["10.0.0.5", "172.20.1.1", "192.168.1.10", "127.0.0.1", "169.254.169.254", "::1", "fd12::1", "::ffff:10.0.0.1"]) {
    await assert.rejects(checkServerUrl("https://mcp.example.com/mcp", "staging", resolveTo("93.184.216.34", target)), /private or internal/, target);
  }
  await assert.rejects(checkServerUrl("https://169.254.169.254/latest", "production"), /private or internal/);
  await assert.rejects(checkServerUrl("https://[::1]/mcp", "production"), /private or internal/);
  await assert.rejects(checkServerUrl("https://nowhere.invalid/mcp", "production", async () => { throw new Error("ENOTFOUND"); }), /Could not resolve/);

  assert.equal(isPrivateAddress("8.8.8.8"), false);
  assert.equal(isPrivateAddress("2606:4700::1111"), false);
  assert.equal(isPrivateAddress("172.32.0.1"), false);
  assert.equal(isPrivateAddress("fe80::1%eth0"), true);
});

test("headers are validated", () => {
  assert.deepEqual(checkHeaders({ Authorization: "Bearer x", "X-Api-Key": "k" }), { Authorization: "Bearer x", "X-Api-Key": "k" });
  assert.throws(() => checkHeaders({ Host: "evil" }), /cannot be set/);
  assert.throws(() => checkHeaders({ "Bad Header": "x" }), /Invalid header name/);
  assert.throws(() => checkHeaders({ "X-A": "line\r\nInjected: 1" }), /Invalid value/);
  assert.throws(() => checkHeaders({ "x-a": "1", "X-A": "2" }), /twice/);
});

test("remote tool names are prefixed, sanitized, truncated and unique", () => {
  assert.equal(remoteToolName("sentry", "list_issues"), "sentry__list_issues");
  assert.equal(remoteToolName("my-docs", "pages.get/v2"), "my-docs__pages_get_v2");
  const long = remoteToolName("a".repeat(40), "b".repeat(60));
  assert.equal(long.length, 64);
  assert.match(long, /^[a-zA-Z0-9_-]{1,64}$/);
  assert.equal(remoteToolName("x", "a.b", new Set(["x__a_b"])), "x__a_b_2");
  assert.equal(remoteToolName("a".repeat(40), "b".repeat(60), new Set([long])).length, 64);
});

test("remote MCP tools are listed with a prefix and callable through it; a dead server is skipped", async () => {
  const local = new McpServer({ name: "local", version: "1.0.0" });
  local.registerTool("ping", { description: "Ping" }, async () => ok("pong"));
  const started = Date.now();
  const toolbox = await McpToolbox.connect([local], {
    timeoutMs: 1_500,
    remote: [
      { name: "issues", url: live.url, headers: { Authorization: `Bearer ${SECRET}` } },
      { name: "dead", url: dead.url },
      { name: "noauth", url: live.url },
    ],
  });
  try {
    assert.ok(Date.now() - started < 5_000, "a dead server must not block the others");
    assert.deepEqual(toolbox.tools.map((tool) => tool.name), ["ping", "issues__get_issue", "issues__whoami"]);
    assert.deepEqual(toolbox.remoteToolNames(), ["issues__get_issue", "issues__whoami"]);
    const getIssue = toolbox.tools.find((tool) => tool.name === "issues__get_issue")!;
    assert.match(getIssue.description ?? "", /^\[external: issues\] Fetch an issue/);
    assert.equal(getIssue.input_schema.type, "object");

    const [issues, deadStatus, noauth] = toolbox.remote;
    assert.deepEqual(issues.tools?.map((tool) => tool.name), ["get.issue", "whoami"]);
    assert.equal(issues.error, null);
    assert.equal(deadStatus.tools, null);
    assert.match(deadStatus.error ?? "", /did not respond/);
    assert.ok(noauth.error, "a server rejecting the request is skipped");

    const result = await toolbox.call("issues__get_issue", { id: "42" });
    assert.equal(result.is_error, false, result.text);
    assert.equal(result.text, "issue 42: crash on login");
    assert.equal((await toolbox.call("ping", {})).text, "pong");
    assert.equal((await toolbox.call("get.issue", { id: "1" })).is_error, true, "original remote names are not routable");

    toolbox.restrictTo(new Set(["ping", ...toolbox.remoteToolNames()]));
    assert.equal(toolbox.tools.length, 3);
  } finally {
    await toolbox.close();
  }
});

test("workspace MCP servers: headers stay encrypted and are never returned; test stores tools", async () => {
  const org = await pool.query<{ id: string }>("INSERT INTO orgs (name) VALUES ($1) RETURNING id", [`MCP test ${randomUUID().slice(0, 8)}`]);
  const orgId = org.rows[0].id;
  const email = `admin-${randomUUID()}@mcp-test.example`;
  const userRow = await pool.query<{ id: string }>(
    "INSERT INTO users (org_id, email, role, password_hash) VALUES ($1, $2, 'super_admin', 'test') RETURNING id", [orgId, email],
  );
  const user: AuthenticatedUser = { id: userRow.rows[0].id, org_id: orgId, email, name: null, role: "super_admin", session_id: randomUUID() };
  try {
    const created = await createMcpServer(user, { name: "issues", url: live.url, headers: { Authorization: `Bearer ${SECRET}` } });
    assert.deepEqual(created.header_names, ["Authorization"]);
    assert.ok(!JSON.stringify(created).includes(SECRET));
    const stored = await pool.query<{ headers_ciphertext: string }>("SELECT headers_ciphertext FROM workspace_mcp_servers WHERE id = $1", [created.id]);
    assert.ok(!stored.rows[0].headers_ciphertext.includes(SECRET));
    assert.deepEqual(openHeaders(stored.rows[0].headers_ciphertext), { Authorization: `Bearer ${SECRET}` });
    assert.ok(!JSON.stringify(await listMcpServers(orgId)).includes(SECRET));

    await assert.rejects(createMcpServer(user, { name: "issues", url: live.url }), /already exists/);
    await assert.rejects(updateMcpServer(user, created.id, { url: "http://localhost:1/mcp" }), /Re-enter the headers/);

    const tested = await testMcpServer(user, created.id);
    assert.equal(tested.ok, true, tested.error ?? "");
    assert.deepEqual(tested.server.tools, ["get.issue", "whoami"]);
    assert.equal(tested.server.last_error, null);

    const off = await updateMcpServer(user, created.id, { is_enabled: false });
    assert.equal(off.is_enabled, false);
    assert.deepEqual(off.tools, ["get.issue", "whoami"], "toggling keeps the discovered tools");
    assert.equal((await listMcpServers(orgId, true)).length, 0);

    await updateMcpServer(user, created.id, { headers: {} });
    const failed = await testMcpServer(user, created.id);
    assert.equal(failed.ok, false);
    assert.ok(failed.server.last_error);

    await deleteMcpServer(user, created.id);
    await assert.rejects(deleteMcpServer(user, created.id), /not found/);
    const audited = await pool.query<{ action: string; detail: unknown }>("SELECT action, detail FROM audit_log WHERE org_id = $1 ORDER BY created_at", [orgId]);
    assert.deepEqual([...new Set(audited.rows.map((row) => row.action))], ["mcp_server.create", "mcp_server.update", "mcp_server.delete"]);
    assert.ok(!JSON.stringify(audited.rows).includes(SECRET));
  } finally {
    await pool.query("DELETE FROM audit_log WHERE org_id = $1", [orgId]);
    await pool.query("DELETE FROM orgs WHERE id = $1", [orgId]);
  }
});

after(async () => {
  await pool.end();
});
