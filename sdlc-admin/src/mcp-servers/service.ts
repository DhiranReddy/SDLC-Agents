import { audit } from "../audit.js";
import { McpToolbox, type RemoteMcpServer, type RemoteStatus } from "../agent/toolbox.js";
import { pool } from "../db.js";
import { AppError, badRequest, conflict, notFound } from "../errors.js";
import type { AuthenticatedUser } from "../models.js";
import { decryptSecret, encryptSecret } from "../secrets.js";
import { connectCooldown } from "./cooldown.js";
import { checkHeaders, checkServerName, checkServerUrl } from "./validation.js";

interface ServerRow {
  id: string;
  name: string;
  url: string;
  headers_ciphertext: string | null;
  is_enabled: boolean;
  tools: unknown;
  last_error: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface McpServerOut {
  id: string;
  name: string;
  url: string;
  host: string;
  /** Names only; values are write-only. */
  header_names: string[];
  is_enabled: boolean;
  tools: string[];
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface McpServerInput {
  name: string;
  url: string;
  headers?: Record<string, string>;
  is_enabled?: boolean;
}

const COLUMNS = "id, name, url, headers_ciphertext, is_enabled, tools, last_error, created_at, updated_at";

export function sealHeaders(headers: Record<string, string> | undefined): string | null {
  return headers && Object.keys(headers).length ? encryptSecret(JSON.stringify(headers)) : null;
}

export function openHeaders(ciphertext: string | null): Record<string, string> {
  if (!ciphertext) return {};
  const value = JSON.parse(decryptSecret(ciphertext)) as unknown;
  return value && typeof value === "object" ? value as Record<string, string> : {};
}

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

const toolNames = (tools: unknown): string[] => Array.isArray(tools) ? tools.filter((item): item is string => typeof item === "string") : [];

function serverOut(row: ServerRow): McpServerOut {
  let headerNames: string[] = [];
  try {
    headerNames = Object.keys(openHeaders(row.headers_ciphertext));
  } catch {
    // Unreadable (e.g. the encryption key changed): shown without names; re-enter them to fix.
  }
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    host: hostOf(row.url),
    header_names: headerNames,
    is_enabled: row.is_enabled,
    tools: toolNames(row.tools),
    last_error: row.last_error,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

const isUniqueViolation = (error: unknown) => (error as { code?: string }).code === "23505";

async function ownedRow(orgId: string, id: string): Promise<ServerRow> {
  const result = await pool.query<ServerRow>(`SELECT ${COLUMNS} FROM workspace_mcp_servers WHERE id = $1 AND org_id = $2`, [id, orgId]);
  if (!result.rows[0]) throw notFound("MCP server not found");
  return result.rows[0];
}

export async function listMcpServers(orgId: string, enabledOnly = false): Promise<McpServerOut[]> {
  const result = await pool.query<ServerRow>(
    `SELECT ${COLUMNS} FROM workspace_mcp_servers WHERE org_id = $1 ${enabledOnly ? "AND is_enabled" : ""} ORDER BY lower(name)`,
    [orgId],
  );
  return result.rows.map(serverOut);
}

export async function createMcpServer(user: AuthenticatedUser, input: McpServerInput): Promise<McpServerOut> {
  const name = checkServerName(input.name);
  const url = (await checkServerUrl(input.url)).toString();
  const headers = checkHeaders(input.headers ?? {});
  try {
    const result = await pool.query<ServerRow>(
      `INSERT INTO workspace_mcp_servers (org_id, name, url, headers_ciphertext, is_enabled, created_by_id)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${COLUMNS}`,
      [user.org_id, name, url, sealHeaders(headers), input.is_enabled ?? true, user.id],
    );
    await audit(user.org_id, user.email, "mcp_server.create", { server_id: result.rows[0].id, name, host: hostOf(url), header_names: Object.keys(headers) });
    return serverOut(result.rows[0]);
  } catch (error) {
    if (isUniqueViolation(error)) throw conflict(`An MCP server named ${name} already exists`);
    throw error;
  }
}

export async function updateMcpServer(user: AuthenticatedUser, id: string, input: Partial<McpServerInput>): Promise<McpServerOut> {
  const row = await ownedRow(user.org_id, id);
  const name = input.name === undefined ? row.name : checkServerName(input.name);
  const url = input.url === undefined ? row.url : (await checkServerUrl(input.url)).toString();
  // Stored headers (often credentials) must never follow the server to a different origin unless re-entered.
  if (input.headers === undefined && row.headers_ciphertext && new URL(url).origin !== new URL(row.url).origin) {
    throw badRequest("Re-enter the headers when moving the server to a different host");
  }
  const ciphertext = input.headers === undefined ? row.headers_ciphertext : sealHeaders(checkHeaders(input.headers));
  const moved = url !== row.url || input.headers !== undefined;
  try {
    const result = await pool.query<ServerRow>(
      `UPDATE workspace_mcp_servers SET name = $3, url = $4, headers_ciphertext = $5, is_enabled = $6,
         tools = CASE WHEN $7 THEN '[]'::jsonb ELSE tools END, last_error = CASE WHEN $7 THEN NULL ELSE last_error END, updated_at = now()
       WHERE id = $1 AND org_id = $2 RETURNING ${COLUMNS}`,
      [id, user.org_id, name, url, ciphertext, input.is_enabled ?? row.is_enabled, moved],
    );
    connectCooldown.clear(id);
    const changed = Object.entries(input).filter(([, value]) => value !== undefined).map(([key]) => key);
    await audit(user.org_id, user.email, "mcp_server.update", {
      server_id: id, name, changed, ...(input.headers ? { header_names: Object.keys(input.headers) } : {}),
    });
    return serverOut(result.rows[0]);
  } catch (error) {
    if (isUniqueViolation(error)) throw conflict(`An MCP server named ${name} already exists`);
    throw error;
  }
}

export async function deleteMcpServer(user: AuthenticatedUser, id: string): Promise<void> {
  const row = await ownedRow(user.org_id, id);
  await pool.query("DELETE FROM workspace_mcp_servers WHERE id = $1 AND org_id = $2", [id, user.org_id]);
  connectCooldown.clear(id);
  await audit(user.org_id, user.email, "mcp_server.delete", { server_id: id, name: row.name, host: hostOf(row.url) });
}

/** Re-validates the URL (DNS may have changed since it was saved) and decrypts the headers for a connection. */
async function remoteServer(row: ServerRow): Promise<RemoteMcpServer> {
  await checkServerUrl(row.url);
  let headers: Record<string, string>;
  try {
    headers = openHeaders(row.headers_ciphertext);
  } catch {
    throw badRequest("Stored headers could not be decrypted; re-enter them");
  }
  return { name: row.name, url: row.url, headers };
}

async function recordStatus(id: string, status: Pick<RemoteStatus, "tools" | "error">): Promise<void> {
  await pool.query(
    `UPDATE workspace_mcp_servers SET last_error = $2, tools = COALESCE($3::jsonb, tools) WHERE id = $1`,
    [id, status.error, status.tools ? JSON.stringify(status.tools.map((tool) => tool.name)) : null],
  );
}

export async function testMcpServer(user: AuthenticatedUser, id: string) {
  const row = await ownedRow(user.org_id, id);
  let status: RemoteStatus;
  try {
    const toolbox = await McpToolbox.connect([], { remote: [await remoteServer(row)] });
    status = toolbox.remote[0];
    await toolbox.close();
  } catch (error) {
    status = { name: row.name, tools: null, error: error instanceof AppError ? error.message : String(error) };
  }
  await recordStatus(id, status);
  if (status.error) connectCooldown.failed(id, status.error);
  else connectCooldown.clear(id);
  return { ok: !status.error, error: status.error, tools: status.tools ?? [], server: serverOut(await ownedRow(user.org_id, id)) };
}

/** Checks that the chosen ids are enabled servers in the user's org. */
export async function checkChosenServers(orgId: string, ids: string[]): Promise<void> {
  const unique = [...new Set(ids)];
  if (!unique.length) return;
  const found = await pool.query(
    "SELECT 1 FROM workspace_mcp_servers WHERE org_id = $1 AND is_enabled AND id = ANY($2::uuid[])",
    [orgId, unique.filter((id) => /^[0-9a-f-]{36}$/i.test(id))],
  );
  if (found.rowCount !== unique.length) throw badRequest("Some MCP servers were not found or are switched off");
}

export interface ChatRemoteServers {
  servers: Array<RemoteMcpServer & { id: string }>;
  /** Servers that could not be used before connecting (e.g. their URL is no longer allowed). */
  skipped: RemoteStatus[];
}

/** The org's enabled servers for a chat turn; `ids` limits them (omitted = all enabled). */
export async function chatRemoteServers(orgId: string, ids?: string[]): Promise<ChatRemoteServers> {
  if (ids && !ids.length) return { servers: [], skipped: [] };
  const result = await pool.query<ServerRow>(
    `SELECT ${COLUMNS} FROM workspace_mcp_servers WHERE org_id = $1 AND is_enabled ${ids ? "AND id = ANY($2::uuid[])" : ""} ORDER BY lower(name)`,
    ids ? [orgId, ids] : [orgId],
  );
  const servers: ChatRemoteServers["servers"] = [];
  const skipped: RemoteStatus[] = [];
  for (const row of result.rows) {
    const cooling = connectCooldown.blocked(row.id);
    if (cooling) {
      skipped.push({ name: row.name, tools: null, error: `${cooling.error} (skipped until ${cooling.retryAt.toISOString()}; use Test on the Integrations page to retry now)` });
      continue;
    }
    try {
      servers.push({ id: row.id, ...await remoteServer(row) });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      skipped.push({ name: row.name, tools: null, error: message });
      await recordStatus(row.id, { tools: null, error: message });
    }
  }
  return { servers, skipped };
}

/** Stores what a chat turn's connection found, so the integrations page shows dead servers. */
export async function recordChatConnections(servers: ChatRemoteServers["servers"], statuses: RemoteStatus[]): Promise<void> {
  await Promise.all(servers.map(async (server) => {
    const status = statuses.find((item) => item.name === server.name);
    if (!status) return;
    if (status.error) connectCooldown.failed(server.id, status.error);
    else connectCooldown.clear(server.id);
    await recordStatus(server.id, status).catch(() => undefined);
  }));
}
