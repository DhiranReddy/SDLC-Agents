import Anthropic from "@anthropic-ai/sdk";
import { settings } from "../../config.js";
import { AppError, notConfigured } from "../../errors.js";
import { AgentStopped, type ModelProvider, type ModelResponse, type ModelTurn } from "./types.js";

let client: Anthropic | null = null;

export function anthropic(): Anthropic {
  if (!settings.ANTHROPIC_API_KEY) throw notConfigured("anthropic.api_key");
  client ??= new Anthropic({ apiKey: settings.ANTHROPIC_API_KEY, maxRetries: 4, timeout: 600_000 });
  return client;
}

export class AnthropicProvider implements ModelProvider {
  readonly id = "anthropic";
  private readonly client?: Pick<Anthropic, "messages">;

  /** `client` overrides the shared SDK client (tests). */
  constructor(client?: Pick<Anthropic, "messages">, apiKey?: string) {
    this.client = client ?? (apiKey ? new Anthropic({ apiKey, maxRetries: 4, timeout: 600_000 }) : undefined);
  }

  async stream(turn: ModelTurn): Promise<ModelResponse> {
    const client = this.client ?? anthropic();
    const params: Anthropic.Messages.MessageCreateParamsNonStreaming = {
      model: turn.model,
      max_tokens: turn.maxTokens,
      system: [{ type: "text", text: turn.system, cache_control: { type: "ephemeral" } }],
      tools: turn.tools,
      messages: turn.messages,
    };
    let response: Anthropic.Messages.Message;
    try {
      if (turn.onTextDelta) {
        const onTextDelta = turn.onTextDelta;
        const stream = client.messages.stream(params, { signal: turn.signal });
        stream.on("streamEvent", (event) => {
          if (event.type === "content_block_start" && event.content_block.type === "text") turn.onTextBlock?.();
        });
        stream.on("text", (delta) => {
          if (delta) onTextDelta(delta);
        });
        response = await stream.finalMessage();
      } else {
        response = await client.messages.create(params, { signal: turn.signal });
      }
    } catch (error) {
      if (error instanceof Anthropic.APIUserAbortError || turn.signal?.aborted) throw new AgentStopped("stopped");
      if (error instanceof Anthropic.APIError) throw new AppError(502, `AI model request failed (${error.status ?? "network"}): ${error.message}`);
      throw error;
    }
    const content: ModelResponse["content"] = [];
    for (const block of response.content) {
      if (block.type === "text") content.push({ type: "text", text: block.text });
      else if (block.type === "tool_use") content.push({ type: "tool_use", id: block.id, name: block.name, input: block.input });
    }
    return {
      content,
      stop_reason: response.stop_reason,
      usage: {
        input_tokens: response.usage.input_tokens + (response.usage.cache_read_input_tokens ?? 0) + (response.usage.cache_creation_input_tokens ?? 0),
        output_tokens: response.usage.output_tokens,
      },
    };
  }
}
