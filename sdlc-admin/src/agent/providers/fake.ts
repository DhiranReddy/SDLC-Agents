import { AgentStopped, type MessageParam, type ModelProvider, type ModelResponse, type ModelTurn } from "./types.js";

/** Model id prefix that selects the fake provider (e.g. `fake:echo`); AGENT_PROVIDER=fake routes every model to it. */
export const FAKE_PREFIX = "fake:";

/**
 * A message containing `[[tool:<name> <json input>]]` makes the fake model call that tool, e.g.
 * `[[tool:start_fix {"project_name":"E2E Project","ticket_id":"101"}]]`.
 */
const TOOL_DIRECTIVE = /\[\[tool:([A-Za-z0-9_.-]+)\s*(\{[\s\S]*?\})?\s*\]\]/;

function blockText(content: MessageParam["content"]): string {
  if (typeof content === "string") return content;
  return content.map((block) => (block.type === "text" ? block.text : "")).filter(Boolean).join("\n");
}

function toolResultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((item: { type?: string; text?: string }) => (item.type === "text" ? item.text ?? "" : "")).join("\n");
}

const tokens = (text: string) => Math.max(1, Math.ceil(text.length / 4));

/**
 * Deterministic, offline model for development and end-to-end tests: echoes the last user message, calls a tool when
 * asked to with a `[[tool:...]]` directive, and reports the tool's result. Never enabled in production.
 */
export class FakeProvider implements ModelProvider {
  readonly id = "fake";

  /** `delayMs` spaces out streamed chunks so clients see the reply arrive in pieces. */
  constructor(private readonly delayMs = 15) {}

  async stream(turn: ModelTurn): Promise<ModelResponse> {
    const last = turn.messages[turn.messages.length - 1];
    const input = tokens(turn.system) + turn.messages.reduce((sum, message) => sum + tokens(JSON.stringify(message.content)), 0);
    if (!last) return this.reply(turn, "Echo: (empty conversation)", input);

    if (last.role === "user" && Array.isArray(last.content) && last.content.some((block) => block.type === "tool_result")) {
      const previous = turn.messages[turn.messages.length - 2];
      const names = new Map<string, string>();
      if (previous && Array.isArray(previous.content)) {
        for (const block of previous.content) if (block.type === "tool_use") names.set(block.id, block.name);
      }
      const lines = last.content.flatMap((block) =>
        block.type === "tool_result"
          ? [`Tool ${names.get(block.tool_use_id) ?? "call"} ${block.is_error ? "failed" : "finished"}: ${toolResultText(block.content)}`]
          : [],
      );
      return this.reply(turn, lines.join("\n\n"), input);
    }

    const text = last.role === "user" ? blockText(last.content) : "";
    const directive = TOOL_DIRECTIVE.exec(text);
    if (directive) {
      const [, name, json] = directive;
      if (!turn.tools.some((tool) => tool.name === name)) return this.reply(turn, `Tool ${name} is not available.`, input);
      let toolInput: unknown;
      try {
        toolInput = json ? JSON.parse(json) : {};
      } catch {
        return this.reply(turn, `Invalid JSON input for tool ${name}.`, input);
      }
      this.checkAborted(turn);
      const callCount = turn.messages.filter((message) => message.role === "assistant").length;
      return {
        content: [{ type: "tool_use", id: `fake_tool_${callCount + 1}`, name, input: toolInput }],
        stop_reason: "tool_use",
        usage: { input_tokens: input, output_tokens: tokens(json ?? name) },
      };
    }
    return this.reply(turn, `Echo: ${text.trim() || "(no text)"}`, input);
  }

  private checkAborted(turn: ModelTurn): void {
    if (turn.signal?.aborted) throw new AgentStopped("stopped");
  }

  private async reply(turn: ModelTurn, text: string, inputTokens: number): Promise<ModelResponse> {
    this.checkAborted(turn);
    if (turn.onTextDelta) {
      turn.onTextBlock?.();
      for (const chunk of text.match(/\S+\s*|\s+/g) ?? [text]) {
        if (this.delayMs) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
        this.checkAborted(turn);
        turn.onTextDelta(chunk);
      }
    }
    return { content: [{ type: "text", text }], stop_reason: "end_turn", usage: { input_tokens: inputTokens, output_tokens: tokens(text) } };
  }
}
