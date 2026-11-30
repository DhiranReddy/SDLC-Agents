import { json, request } from "./api";

export interface McpServer {
  id: string;
  name: string;
  url: string;
  host: string;
  /** Header values are write-only. */
  header_names: string[];
  is_enabled: boolean;
  tools: string[];
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface McpServerTest {
  ok: boolean;
  error: string | null;
  tools: Array<{ name: string; description: string }>;
  server: McpServer;
}

export interface McpServerInput {
  name: string;
  url: string;
  headers?: Record<string, string>;
  is_enabled?: boolean;
}

export const MCP_SERVER_NAME = /^[a-z0-9][a-z0-9-]{1,39}$/;

export const mcpServersApi = {
  list: () => request<{ items: McpServer[] }>("/mcp-servers"),
  create: (body: McpServerInput) => request<McpServer>("/mcp-servers", json(body)),
  update: (id: string, body: Partial<McpServerInput>) => request<McpServer>(`/mcp-servers/${id}`, { ...json(body), method: "PATCH" }),
  remove: (id: string) => request<void>(`/mcp-servers/${id}`, { method: "DELETE" }),
  test: (id: string) => request<McpServerTest>(`/mcp-servers/${id}/test`, { method: "POST" }),
};
