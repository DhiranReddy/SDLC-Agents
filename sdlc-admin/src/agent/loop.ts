import Anthropic from "@anthropic-ai/sdk";
import { settings } from "../config.js";
import { AppError, notConfigured } from "../errors.js";
import type { McpToolbox } from "./toolbox.js";

export type MessageParam = Anthropic.Messages.MessageParam;

let client: Anthropic | null = null;

export function anthropic(): Anthropic {
  if (!settings.ANTHROPIC_API_KEY) throw notConfigured("anthropic.api_key");
  client ??= new Anthropic({ apiKey: settings.ANTHROPIC_API_KEY, maxRetries: 4, timeout: 600_000 });
  return client;
}

export class AgentStopped extends Error {}

export interface AgentOptions {
  system: string;
  /** Conversation so far; the loop appends to it in place so it can be continued later. */
  messages: MessageParam[];
  toolbox: McpToolbox;
  maxSteps: number;
  maxTokens?: number;
  /** Tools that end the loop when called successfully (e.g. submit_fix). */
  stopTools?: string[];
  onText?: (text: string) => Promise<void> | void;
  onToolCall?: (name: string, input: unknown, result: { is_error: boolean; text: string }) => Promise<void> | void;
  /** Checked before every model call; throw AgentStopped (or return true) to end early. */
  shouldStop?: () => Promise<boolean>;
  /** Running token total across calls; the loop stops when it exceeds maxTokens. */
  usage?: { input_tokens: number; output_tokens: number };
}

export interface AgentResult {
  stop: "end_turn" | "tool" | "max_steps" | "max_tokens";
  stop_tool?: { name: string; input: Record<string, unknown> };
  final_text: string;
  usage: { input_tokens: number; output_tokens: number };
}

const KEEP_RECENT_MESSAGES = 24;

/** Replaces old tool outputs with a placeholder so long runs stay within the context window. */
function compact(messages: MessageParam[]): void {
  for (let index = 1; index < messages.length - KEEP_RECENT_MESSAGES; index++) {
    const message = messages[index];
    if (message.role !== "user" || typeof message.content === "string") continue;
    for (const block of message.content) {
      if (block.type === "tool_result" && Array.isArray(block.content) && block.content.some((item) => item.type !== "text" || item.text.length > 400)) {
        block.content = [{ type: "text", text: "[older tool output removed to save context; call the tool again if needed]" }];
      }
    }
  }
}

/** Tool-use loop: the model plans and acts only through MCP tools until it finishes or a limit is hit. */
export async function runAgent(options: AgentOptions): Promise<AgentResult> {
  const usage = options.usage ?? { input_tokens: 0, output_tokens: 0 };
  let finalText = "";
  for (let step = 0; step < options.maxSteps; step++) {
    if (options.shouldStop && await options.shouldStop()) throw new AgentStopped("stopped");
    if (options.maxTokens && usage.input_tokens + usage.output_tokens > options.maxTokens) {
      return { stop: "max_tokens", final_text: finalText, usage };
    }
    compact(options.messages);
    let response: Anthropic.Messages.Message;
    try {
      response = await anthropic().messages.create({
        model: settings.ANTHROPIC_MODEL,
        max_tokens: settings.ANTHROPIC_MAX_OUTPUT_TOKENS,
        system: [{ type: "text", text: options.system, cache_control: { type: "ephemeral" } }],
        tools: options.toolbox.tools,
        messages: options.messages,
      });
    } catch (error) {
      if (error instanceof Anthropic.APIError) throw new AppError(502, `AI model request failed (${error.status ?? "network"}): ${error.message}`);
      throw error;
    }
    usage.input_tokens += response.usage.input_tokens + (response.usage.cache_read_input_tokens ?? 0) + (response.usage.cache_creation_input_tokens ?? 0);
    usage.output_tokens += response.usage.output_tokens;

    const assistant: Anthropic.Messages.ContentBlockParam[] = [];
    const toolUses: Anthropic.Messages.ToolUseBlock[] = [];
    for (const block of response.content) {
      if (block.type === "text") {
        assistant.push({ type: "text", text: block.text });
        if (block.text.trim()) {
          finalText = block.text;
          await options.onText?.(block.text);
        }
      } else if (block.type === "tool_use") {
        assistant.push({ type: "tool_use", id: block.id, name: block.name, input: block.input });
        toolUses.push(block);
      }
    }
    if (!assistant.length) assistant.push({ type: "text", text: "(no response)" });
    options.messages.push({ role: "assistant", content: assistant });

    if (response.stop_reason !== "tool_use" || !toolUses.length) {
      return { stop: "end_turn", final_text: finalText, usage };
    }
    const results: Anthropic.Messages.ToolResultBlockParam[] = [];
    let stopTool: AgentResult["stop_tool"];
    for (const use of toolUses) {
      const result = await options.toolbox.call(use.name, use.input);
      await options.onToolCall?.(use.name, use.input, result);
      results.push({ type: "tool_result", tool_use_id: use.id, content: result.content, is_error: result.is_error });
      if (!result.is_error && options.stopTools?.includes(use.name)) {
        stopTool = { name: use.name, input: (use.input ?? {}) as Record<string, unknown> };
      }
    }
    options.messages.push({ role: "user", content: results });
    if (stopTool) return { stop: "tool", stop_tool: stopTool, final_text: finalText, usage };
  }
  return { stop: "max_steps", final_text: finalText, usage };
}
