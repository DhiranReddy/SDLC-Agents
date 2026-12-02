import type Anthropic from "@anthropic-ai/sdk";
import { settings } from "../config.js";
import { AgentStopped, selectProvider, type FetchLike, type MessageParam, type ModelProvider } from "./providers/index.js";
import type { McpToolbox } from "./toolbox.js";

export { AgentStopped, anthropic, type MessageParam } from "./providers/index.js";

export interface AgentOptions {
  system: string;
  /** Model id as offered in the chat picker (`azure:<deployment>` for Azure OpenAI); defaults to AGENT_FIX_MODEL. */
  model?: string;
  /** Conversation so far; the loop appends to it in place so it can be continued later. */
  messages: MessageParam[];
  toolbox: McpToolbox;
  maxSteps: number;
  maxTokens?: number;
  /** Tools that end the loop when called successfully (e.g. submit_fix). */
  stopTools?: string[];
  onText?: (text: string) => Promise<void> | void;
  /** Receives the model's text as it is generated; setting it switches to the streaming API. */
  onTextDelta?: (text: string) => void;
  onToolStart?: (id: string, name: string, input: unknown) => Promise<void> | void;
  onToolCall?: (name: string, input: unknown, result: { is_error: boolean; text: string }, id: string) => Promise<void> | void;
  /** Aborts the model request in flight and stops before the next step or tool call. */
  signal?: AbortSignal;
  /** Anthropic client override (tests). */
  client?: Pick<Anthropic, "messages">;
  anthropicApiKey?: string;
  copilotToken?: string;
  /** fetch override for HTTP-based providers such as Azure OpenAI (tests). */
  fetch?: FetchLike;
  /** Provider override (tests); `model` is then passed through unchanged. */
  provider?: ModelProvider;
  /** Checked before every model call; throw AgentStopped (or return true) to end early. */
  shouldStop?: () => Promise<boolean>;
  /** Running token total across calls; the loop stops when it exceeds maxTokens. */
  usage?: { input_tokens: number; output_tokens: number };
  /** Tool calls allowed in total; with `toolCalls` the count is shared across several loops (e.g. fix attempts). */
  maxToolCalls?: number;
  toolCalls?: { count: number };
}

export interface AgentResult {
  stop: "end_turn" | "tool" | "max_steps" | "max_tokens" | "max_tool_calls";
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
  const toolCalls = options.toolCalls ?? { count: 0 };
  const stopIfAborted = () => {
    if (options.signal?.aborted) throw new AgentStopped("stopped");
  };
  const modelId = options.model ?? settings.AGENT_FIX_MODEL ?? settings.ANTHROPIC_MODEL;
  const selected = options.provider
    ? { provider: options.provider, model: modelId, maxTokens: settings.ANTHROPIC_MAX_OUTPUT_TOKENS }
    : selectProvider(modelId, {
      anthropicClient: options.client,
      anthropicApiKey: options.anthropicApiKey,
      copilotToken: options.copilotToken,
      fetch: options.fetch,
    });
  let finalText = "";
  let streamedText = false;
  for (let step = 0; step < options.maxSteps; step++) {
    stopIfAborted();
    if (options.shouldStop && await options.shouldStop()) throw new AgentStopped("stopped");
    if (options.maxTokens && usage.input_tokens + usage.output_tokens > options.maxTokens) {
      return { stop: "max_tokens", final_text: finalText, usage };
    }
    compact(options.messages);
    // Separate text blocks (e.g. before and after tool calls) the same way final replies join them.
    let newBlock = false;
    const onTextDelta = options.onTextDelta;
    let response;
    let managedStopTool: AgentResult["stop_tool"];
    let managedLimitHit = false;
    const managedMessages: MessageParam[] = [];
    try {
      response = await selected.provider.stream({
        model: selected.model,
        system: options.system,
        messages: options.messages,
        tools: options.toolbox.tools,
        maxTokens: selected.maxTokens,
        signal: options.signal,
        callTool: async (name, input) => {
          stopIfAborted();
          if (options.shouldStop && await options.shouldStop()) throw new AgentStopped("stopped");
          if (managedStopTool) {
            return { content: [{ type: "text", text: "The run has already submitted or requested clarification; no further tools will run." }], is_error: true, text: "The run has already stopped." };
          }
          if (options.maxToolCalls !== undefined && toolCalls.count >= options.maxToolCalls) {
            managedLimitHit = true;
            return { content: [{ type: "text", text: "Tool call limit reached; not run." }], is_error: true, text: "Tool call limit reached; not run." };
          }
          toolCalls.count += 1;
          const result = await options.toolbox.call(name, input, options.signal);
          stopIfAborted();
          const id = `managed_${step}_${toolCalls.count}`;
          managedMessages.push(
            { role: "assistant", content: [{ type: "tool_use", id, name, input }] },
            { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: result.content, is_error: result.is_error }] },
          );
          if (!result.is_error && options.stopTools?.includes(name)) {
            managedStopTool = { name, input: (input ?? {}) as Record<string, unknown> };
          }
          return result;
        },
        onToolStart: options.onToolStart,
        onToolCall: options.onToolCall,
        maxToolCalls: options.maxToolCalls === undefined ? undefined : options.maxToolCalls - toolCalls.count,
        maxToolTurns: options.maxSteps,
        ...(onTextDelta
          ? {
            onTextBlock: () => {
              newBlock = true;
            },
            onTextDelta: (delta: string) => {
              if (!delta) return;
              if (newBlock && streamedText) onTextDelta("\n\n");
              newBlock = false;
              streamedText = true;
              onTextDelta(delta);
            },
          }
          : {}),
      });
    } catch (error) {
      if (options.signal?.aborted) throw new AgentStopped("stopped");
      throw error;
    }
    usage.input_tokens += response.usage.input_tokens;
    usage.output_tokens += response.usage.output_tokens;
    options.messages.push(...managedMessages);

    const assistant: Anthropic.Messages.ContentBlockParam[] = [];
    const toolUses: Array<{ id: string; name: string; input: unknown }> = [];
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

    if (managedStopTool) return { stop: "tool", stop_tool: managedStopTool, final_text: finalText, usage };
    if (managedLimitHit) return { stop: "max_tool_calls", final_text: finalText, usage };
    if (response.stop_reason !== "tool_use" || !toolUses.length) {
      return { stop: "end_turn", final_text: finalText, usage };
    }
    const results: Anthropic.Messages.ToolResultBlockParam[] = [];
    let stopTool: AgentResult["stop_tool"];
    let limitHit = false;
    for (const use of toolUses) {
      stopIfAborted();
      if (options.shouldStop && await options.shouldStop()) throw new AgentStopped("stopped");
      if (stopTool) {
        results.push({ type: "tool_result", tool_use_id: use.id, content: [{ type: "text", text: "Run already stopped by the preceding tool; not run." }], is_error: true });
        continue;
      }
      if (limitHit || (options.maxToolCalls !== undefined && toolCalls.count >= options.maxToolCalls)) {
        // Every tool_use still needs a result to keep the conversation valid.
        limitHit = true;
        results.push({ type: "tool_result", tool_use_id: use.id, content: [{ type: "text", text: "Tool call limit reached; not run." }], is_error: true });
        continue;
      }
      toolCalls.count += 1;
      await options.onToolStart?.(use.id, use.name, use.input);
      const result = await options.toolbox.call(use.name, use.input, options.signal);
      stopIfAborted();
      await options.onToolCall?.(use.name, use.input, result, use.id);
      results.push({ type: "tool_result", tool_use_id: use.id, content: result.content, is_error: result.is_error });
      if (!result.is_error && options.stopTools?.includes(use.name)) {
        stopTool = { name: use.name, input: (use.input ?? {}) as Record<string, unknown> };
      }
    }
    options.messages.push({ role: "user", content: results });
    if (stopTool) return { stop: "tool", stop_tool: stopTool, final_text: finalText, usage };
    if (limitHit) return { stop: "max_tool_calls", final_text: finalText, usage };
  }
  return { stop: "max_steps", final_text: finalText, usage };
}
