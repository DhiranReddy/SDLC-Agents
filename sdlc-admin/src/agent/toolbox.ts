import type Anthropic from "@anthropic-ai/sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { truncate } from "../utils.js";
import { settings } from "../config.js";
import { markSpanFailed, withSpan } from "../observability/tracing.js";

type ToolResultContent = Exclude<Anthropic.Messages.ToolResultBlockParam["content"], string | undefined>;

const MAX_TOOL_TEXT = 30_000;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

const MAX_TOOL_NAME = 64;
const MAX_REMOTE_DESCRIPTION = 2000;
const REMOTE_CONNECT_TIMEOUT_MS = 8_000;
const REMOTE_CALL_TIMEOUT_MS = 120_000;

/** An organisation's external MCP server, reached over Streamable HTTP. */
export interface RemoteMcpServer {
  /** Unique, used as the tool-name prefix. */
  name: string;
  url: string;
  headers?: Record<string, string>;
}

export interface ConnectOptions {
  remote?: RemoteMcpServer[];
  /** Per remote server; a server that does not connect and list its tools in time is skipped. */
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export interface RemoteStatus {
  name: string;
  /** Original tool names, or null when the server was skipped. */
  tools: Array<{ name: string; description: string }> | null;
  error: string | null;
}

const sanitizeToolPart = (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, "_");

/** `<server>__<tool>`, limited to the characters and length Anthropic accepts for tool names. */
export function remoteToolName(server: string, tool: string, taken: ReadonlySet<string> = new Set()): string {
  const base = `${sanitizeToolPart(server)}__${sanitizeToolPart(tool)}`.slice(0, MAX_TOOL_NAME);
  let name = base;
  for (let index = 2; taken.has(name); index += 1) {
    const suffix = `_${index}`;
    name = base.slice(0, MAX_TOOL_NAME - suffix.length) + suffix;
  }
  return name;
}

function withTimeout<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

interface Route {
  client: Client;
  /** The tool's name on its server. */
  name: string;
  remote: boolean;
}

const MAX_REMOTE_TOOLS = 100;

async function connectRemote(server: RemoteMcpServer, timeoutMs: number, fetchImpl?: typeof fetch): Promise<{ client: Client; tools: Tool[] } | { error: string }> {
  const client = new Client({ name: "sdlc-agent", version: "1.0.0" });
  const work = async () => {
    const transport = new StreamableHTTPClientTransport(new URL(server.url), {
      requestInit: { headers: server.headers ?? {} },
      ...(fetchImpl ? { fetch: fetchImpl } : {}),
    });
    await client.connect(transport, { timeout: timeoutMs });
    const tools: Tool[] = [];
    let cursor: string | undefined;
    do {
      const page = await client.listTools(cursor ? { cursor } : undefined, { timeout: timeoutMs });
      tools.push(...page.tools);
      cursor = page.nextCursor;
    } while (cursor && tools.length < MAX_REMOTE_TOOLS);
    return tools.slice(0, MAX_REMOTE_TOOLS);
  };
  try {
    const tools = await withTimeout(work(), timeoutMs, `did not respond within ${Math.round(timeoutMs / 1000)}s`);
    return { client, tools };
  } catch (error) {
    await client.close().catch(() => undefined);
    return { error: truncate(error instanceof Error ? error.message : String(error), 500) };
  }
}

/**
 * Connects the agent (MCP client) to in-process MCP servers. Every capability the model has — tickets,
 * code, sandbox, delivery — is an MCP tool, so the same servers can also be exposed over stdio/HTTP.
 * Organisations can add remote servers too; their tools are prefixed with the server name.
 */
export class McpToolbox {
  private readonly routes = new Map<string, Route>();
  tools: Anthropic.Messages.Tool[] = [];
  /** One entry per remote server passed to connect(), in order. */
  remote: RemoteStatus[] = [];

  private constructor(private readonly clients: Client[]) {}

  static async connect(servers: McpServer[], options: ConnectOptions = {}): Promise<McpToolbox> {
    const clients: Client[] = [];
    const toolbox = new McpToolbox(clients);
    for (const server of servers) {
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "sdlc-agent", version: "1.0.0" });
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      clients.push(client);
      const { tools } = await client.listTools();
      for (const tool of tools) {
        if (toolbox.routes.has(tool.name)) throw new Error(`duplicate MCP tool name ${tool.name}`);
        toolbox.routes.set(tool.name, { client, name: tool.name, remote: false });
        toolbox.tools.push({
          name: tool.name,
          description: tool.description ?? "",
          input_schema: tool.inputSchema as Anthropic.Messages.Tool.InputSchema,
        });
      }
    }
    const remote = options.remote ?? [];
    const results = await Promise.all(remote.map((server) => connectRemote(server, options.timeoutMs ?? REMOTE_CONNECT_TIMEOUT_MS, options.fetch)));
    remote.forEach((server, index) => {
      const result = results[index];
      if ("error" in result) {
        toolbox.remote.push({ name: server.name, tools: null, error: result.error });
        return;
      }
      clients.push(result.client);
      const listed: Array<{ name: string; description: string }> = [];
      for (const tool of result.tools) {
        const name = remoteToolName(server.name, tool.name, new Set(toolbox.routes.keys()));
        const description = tool.description ?? "";
        listed.push({ name: tool.name, description });
        toolbox.routes.set(name, { client: result.client, name: tool.name, remote: true });
        toolbox.tools.push({
          name,
          description: truncate(`[external: ${server.name}] ${description}`.trim(), MAX_REMOTE_DESCRIPTION),
          input_schema: { ...(tool.inputSchema as object), type: "object" } as Anthropic.Messages.Tool.InputSchema,
        });
      }
      toolbox.remote.push({ name: server.name, tools: listed, error: null });
    });
    return toolbox;
  }

  /** Model-facing names of the tools that come from remote servers. */
  remoteToolNames(): string[] {
    return [...this.routes].filter(([, route]) => route.remote).map(([name]) => name);
  }

  /** Hides every tool not in `allowed` from the model and refuses calls to them. */
  restrictTo(allowed: ReadonlySet<string>): void {
    this.tools = this.tools.filter((tool) => allowed.has(tool.name));
    for (const name of [...this.routes.keys()]) if (!allowed.has(name)) this.routes.delete(name);
  }

  async call(name: string, input: unknown, signal?: AbortSignal): Promise<{ content: ToolResultContent; is_error: boolean; text: string }> {
    return withSpan("tool", { "langsmith.span.kind": "tool", "gen_ai.tool.name": name }, async () => {
      const result = await this.callTool(name, input, signal);
      if (result.is_error) markSpanFailed();
      return result;
    });
  }

  private async callTool(name: string, input: unknown, signal?: AbortSignal): Promise<{ content: ToolResultContent; is_error: boolean; text: string }> {
    const route = this.routes.get(name);
    if (!route) return { content: [{ type: "text", text: `Unknown tool ${name}` }], is_error: true, text: `Unknown tool ${name}` };
    try {
      const result = await route.client.callTool(
        { name: route.name, arguments: (input ?? {}) as Record<string, unknown> },
        undefined,
        {
          signal,
          // The SDK's 60s default used to time out valid dependency installs and test suites.
          timeout: route.remote ? REMOTE_CALL_TIMEOUT_MS
            : route.name === "run_checks" || route.name === "run_command" ? settings.RUN_MAX_WALL_SECONDS * 1000 + 60_000 : 60_000,
        },
      );
      const content: ToolResultContent = [];
      const texts: string[] = [];
      for (const item of (result.content ?? []) as Array<{ type: string; text?: string; data?: string; mimeType?: string }>) {
        if (item.type === "text" && item.text !== undefined) {
          const text = truncate(item.text, MAX_TOOL_TEXT);
          content.push({ type: "text", text });
          texts.push(text);
        } else if (item.type === "image" && item.data && item.mimeType && IMAGE_TYPES.has(item.mimeType)) {
          content.push({
            type: "image",
            source: { type: "base64", data: item.data, media_type: item.mimeType as "image/png" | "image/jpeg" | "image/gif" | "image/webp" },
          });
        }
      }
      if (!content.length) content.push({ type: "text", text: "(no output)" });
      return { content, is_error: Boolean(result.isError), text: texts.join("\n") };
    } catch (error) {
      const text = `Tool ${name} failed: ${error instanceof Error ? error.message : String(error)}`;
      return { content: [{ type: "text", text }], is_error: true, text };
    }
  }

  async close(): Promise<void> {
    await Promise.all(this.clients.map((client) => client.close().catch(() => undefined)));
  }
}

/** Standard MCP tool results. */
export const ok = (text: string) => ({ content: [{ type: "text" as const, text }] });
export const okJson = (value: unknown) => ok(JSON.stringify(value, null, 2));
export const fail = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });

/** Wraps a tool handler so thrown errors become MCP error results the model can react to. */
export function guarded<Args>(handler: (args: Args) => Promise<{ content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }>; isError?: boolean }>) {
  return async (args: Args) => {
    try {
      return await handler(args);
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error));
    }
  };
}
