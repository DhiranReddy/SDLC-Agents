import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { CopilotClient, RuntimeConnection, convertMcpCallToolResult, type Model as CopilotModel, type Tool as CopilotTool } from "@microsoft/copilot-sdk";
import { AppError } from "../../errors.js";
import { AgentStopped, type ModelProvider, type ModelResponse, type ModelToolResult, type ModelTurn } from "./types.js";

type CopilotClientFactory = (token: string, baseDirectory: string) => CopilotClient;
type ImageAttachment = { type: "blob"; data: string; mimeType: string; displayName: string };
const MODEL_CATALOG_TTL_MS = 5 * 60_000;
const modelCatalog = new Map<string, { expiresAt: number; models: CopilotModel[] }>();

function createClient(token: string, baseDirectory: string): CopilotClient {
  return new CopilotClient({
    mode: "empty",
    runtime: RuntimeConnection.forDefault({ baseDirectory }),
    github: { token, useLoggedInUser: false },
  });
}

async function withClient<T>(token: string, work: (client: CopilotClient) => Promise<T>, factory: CopilotClientFactory = createClient): Promise<T> {
  const baseDirectory = await mkdtemp(join(tmpdir(), "sdlc-agent-copilot-"));
  const client = factory(token, baseDirectory);
  try {
    await client.start();
    return await work(client);
  } finally {
    try {
      await client.stop();
    } finally {
      await rm(baseDirectory, { recursive: true, force: true });
    }
  }
}

/** Uses the user's OAuth token so the runtime returns the models available to that Copilot account. */
export async function copilotModels(token: string, factory?: CopilotClientFactory): Promise<CopilotModel[]> {
  const cacheKey = createHash("sha256").update(token).digest("hex");
  if (!factory) {
    const cached = modelCatalog.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.models;
  }
  const models = await withClient(token, (client) => client.listModels(), factory);
  if (!factory) {
    for (const [key, cached] of modelCatalog) if (cached.expiresAt <= Date.now()) modelCatalog.delete(key);
    if (modelCatalog.size >= 100) modelCatalog.delete(modelCatalog.keys().next().value!);
    modelCatalog.set(cacheKey, { expiresAt: Date.now() + MODEL_CATALOG_TTL_MS, models });
  }
  return models;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function imageAttachment(source: unknown, attachments: ImageAttachment[]): string {
  if (!isRecord(source) || source.type !== "base64" || typeof source.data !== "string" || typeof source.media_type !== "string") {
    return "[image attached]";
  }
  const index = attachments.length + 1;
  attachments.push({
    type: "blob",
    data: source.data,
    mimeType: source.media_type,
    displayName: `Conversation image ${index}`,
  });
  return `[image attachment ${index}]`;
}

function contentToText(content: unknown, attachments: ImageAttachment[]): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((item: unknown) => {
      if (!isRecord(item) || typeof item.type !== "string") return "";
      if (item.type === "text" && typeof item.text === "string") return item.text;
      if (item.type === "image") return imageAttachment(item.source, attachments);
      if (item.type === "tool_use") {
        return `[tool call: ${String(item.name)}]\n${JSON.stringify(item.input ?? {})}`;
      }
      if (item.type === "tool_result") {
        const result = contentToText(item.content, attachments);
        return `[tool result${item.is_error === true ? " (error)" : ""}]\n${result}`;
      }
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

function conversationPrompt(messages: ModelTurn["messages"], attachments: ImageAttachment[]): string {
  return messages
    .map((message) => {
      const body = contentToText(message.content, attachments);
      return `${message.role === "assistant" ? "Assistant" : "User"}:\n${body}`;
    })
    .filter((message) => !message.endsWith("\n"))
    .join("\n\n");
}

function toCopilotToolResult(result: ModelToolResult) {
  const content: Array<{ type: "image"; data: string; mimeType: string } | { type: "text"; text: string }> = [];
  for (const block of result.content) {
    if (block.type === "image" && block.source.type === "base64") {
      content.push({ type: "image", data: block.source.data, mimeType: block.source.media_type });
    } else if ("text" in block && typeof block.text === "string") {
      content.push({ type: "text", text: block.text });
    }
  }
  return convertMcpCallToolResult({
    content: content.length ? content : [{ type: "text", text: "(no output)" }],
    isError: result.is_error,
  });
}

export class CopilotProvider implements ModelProvider {
  readonly id = "copilot";

  constructor(
    private readonly token: string,
    private readonly clientFactory: CopilotClientFactory = createClient,
  ) {}

  async stream(turn: ModelTurn): Promise<ModelResponse> {
    if (!this.token) throw new AppError(412, "Connect GitHub Copilot before selecting a Copilot model");
    if (turn.signal?.aborted) throw new AgentStopped("stopped");
    return withClient(
      this.token,
      async (client) => {
        let toolCalls = 0;
        const definitions: CopilotTool[] = turn.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          parameters: tool.input_schema,
          skipPermission: true,
          handler: async (input: unknown, invocation) => {
            if (!turn.callTool) throw new AppError(500, "Copilot tools are not connected to the agent toolbox");
            const id = invocation.toolCallId;
            if (turn.maxToolCalls !== undefined && toolCalls >= turn.maxToolCalls) {
              return convertMcpCallToolResult({
                content: [{ type: "text", text: "Tool call limit reached; not run." }],
                isError: true,
              });
            }
            toolCalls += 1;
            await turn.onToolStart?.(id, tool.name, input);
            const result = await turn.callTool(tool.name, input);
            await turn.onToolCall?.(tool.name, input, result, id);
            return toCopilotToolResult(result);
          },
        }));

        const session = await client.createSession({
          model: turn.model,
          systemMessage: { mode: "append", content: turn.system },
          tools: { availableTools: turn.tools.length ? ["custom:*"] : [], definitions },
        });
        let inputTokens = 0;
        let outputTokens = 0;
        const onDelta = session.on("assistant.message_delta", (event) => {
          if (!event.agentId) turn.onTextDelta?.(event.data.deltaContent);
        });
        const onUsage = session.on("assistant.usage", (event) => {
          if (event.agentId) return;
          inputTokens += event.data.inputTokens ?? 0;
          outputTokens += event.data.outputTokens ?? 0;
        });
        const onAbort = () => {
          void session.abort();
        };
        turn.signal?.addEventListener("abort", onAbort, { once: true });
        try {
          const attachments: ImageAttachment[] = [];
          const prompt = conversationPrompt(turn.messages, attachments) || "Respond to the user.";
          const response = await session.sendAndWait(
            {
              prompt,
              ...(attachments.length ? { attachments } : {}),
              ...(turn.maxToolTurns !== undefined ? { maxToolTurns: turn.maxToolTurns } : {}),
            },
            600_000,
          );
          if (turn.signal?.aborted) throw new AgentStopped("stopped");
          if (!response) throw new AppError(502, "GitHub Copilot returned no response");
          return {
            content: response.data.content ? [{ type: "text", text: response.data.content }] : [],
            stop_reason: "end_turn",
            usage: { input_tokens: inputTokens, output_tokens: outputTokens },
          };
        } catch (error) {
          if (turn.signal?.aborted) throw new AgentStopped("stopped");
          if (error instanceof AppError) throw error;
          throw new AppError(502, `GitHub Copilot request failed: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
          turn.signal?.removeEventListener("abort", onAbort);
          onDelta();
          onUsage();
          await session.disconnect();
        }
      },
      this.clientFactory,
    );
  }
}
