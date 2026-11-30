import type Anthropic from "@anthropic-ai/sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { truncate } from "../utils.js";

type ToolResultContent = Exclude<Anthropic.Messages.ToolResultBlockParam["content"], string | undefined>;

const MAX_TOOL_TEXT = 30_000;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/**
 * Connects the agent (MCP client) to in-process MCP servers. Every capability the model has — tickets,
 * code, sandbox, delivery — is an MCP tool, so the same servers can also be exposed over stdio/HTTP.
 */
export class McpToolbox {
  private readonly routes = new Map<string, Client>();
  tools: Anthropic.Messages.Tool[] = [];

  private constructor(private readonly clients: Client[]) {}

  static async connect(servers: McpServer[]): Promise<McpToolbox> {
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
        toolbox.routes.set(tool.name, client);
        toolbox.tools.push({
          name: tool.name,
          description: tool.description ?? "",
          input_schema: tool.inputSchema as Anthropic.Messages.Tool.InputSchema,
        });
      }
    }
    return toolbox;
  }

  async call(name: string, input: unknown): Promise<{ content: ToolResultContent; is_error: boolean; text: string }> {
    const client = this.routes.get(name);
    if (!client) return { content: [{ type: "text", text: `Unknown tool ${name}` }], is_error: true, text: `Unknown tool ${name}` };
    try {
      const result = await client.callTool({ name, arguments: (input ?? {}) as Record<string, unknown> });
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
