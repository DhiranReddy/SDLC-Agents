import type Anthropic from "@anthropic-ai/sdk";
import { settings, type Settings } from "../../config.js";
import { AppError, notConfigured } from "../../errors.js";
import { AgentStopped, type FetchLike, type MessageParam, type ModelProvider, type ModelResponse, type ModelTurn, type ToolDefinition } from "./types.js";

export interface AzureOpenAIConfig {
  endpoint: string;
  apiKey: string;
  apiVersion: string;
}

type ContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

export type ChatCompletionMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string | ContentPart[] }
  | { role: "assistant"; content: string | null; tool_calls?: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }> }
  | { role: "tool"; tool_call_id: string; content: string };

export type ChatCompletionTool = { type: "function"; function: { name: string; description: string; parameters: unknown } };

export function azureOpenAIConfig(source: Settings = settings): AzureOpenAIConfig | null {
  if (!source.AZURE_OPENAI_ENDPOINT || !source.AZURE_OPENAI_API_KEY) return null;
  return { endpoint: source.AZURE_OPENAI_ENDPOINT, apiKey: source.AZURE_OPENAI_API_KEY, apiVersion: source.AZURE_OPENAI_API_VERSION };
}

/** Deployments offered in the model picker: only when the endpoint, key and deployment list are all set. */
export function azureDeployments(source: Settings = settings): string[] {
  return azureOpenAIConfig(source) ? source.AZURE_OPENAI_DEPLOYMENTS.map((item) => item.trim()).filter(Boolean) : [];
}

function imagePart(block: Anthropic.Messages.ImageBlockParam): ContentPart {
  const source = block.source;
  if (source.type === "base64") return { type: "image_url", image_url: { url: `data:${source.media_type};base64,${source.data}` } };
  if (source.type === "url") return { type: "image_url", image_url: { url: source.url } };
  return { type: "text", text: "[image omitted: file references are not supported by this model provider]" };
}

const omitted = (type: string): ContentPart => ({ type: "text", text: `[${type} content omitted: not supported by this model provider]` });

function userContent(parts: ContentPart[]): string | ContentPart[] {
  return parts.every((part) => part.type === "text") ? parts.map((part) => (part as { text: string }).text).join("\n\n") : parts;
}

/** Translates the Anthropic-format conversation to Chat Completions messages. */
export function toChatMessages(system: string, messages: MessageParam[]): ChatCompletionMessage[] {
  const out: ChatCompletionMessage[] = [{ role: "system", content: system }];
  for (const message of messages) {
    if (typeof message.content === "string") {
      out.push(message.role === "user" ? { role: "user", content: message.content } : { role: "assistant", content: message.content });
      continue;
    }
    if (message.role === "assistant") {
      const texts: string[] = [];
      const calls: NonNullable<Extract<ChatCompletionMessage, { role: "assistant" }>["tool_calls"]> = [];
      for (const block of message.content) {
        if (block.type === "text") texts.push(block.text);
        else if (block.type === "tool_use") calls.push({ id: block.id, type: "function", function: { name: block.name, arguments: JSON.stringify(block.input ?? {}) } });
      }
      out.push({ role: "assistant", content: texts.length ? texts.join("\n\n") : null, ...(calls.length ? { tool_calls: calls } : {}) });
      continue;
    }
    // Tool results must directly follow the assistant's tool calls; images they return go in a user message after them.
    const parts: ContentPart[] = [];
    for (const block of message.content) {
      if (block.type === "tool_result") {
        const texts: string[] = [];
        const images: ContentPart[] = [];
        const items = typeof block.content === "string" ? [{ type: "text" as const, text: block.content }] : block.content ?? [];
        for (const item of items) {
          if (item.type === "text") texts.push(item.text);
          else if (item.type === "image") images.push(imagePart(item));
          else texts.push(`[${item.type} content omitted]`);
        }
        if (images.length) {
          texts.push(`[${images.length} image(s) attached in the next message]`);
          parts.push({ type: "text", text: `Image(s) returned by tool call ${block.tool_use_id}:` }, ...images);
        }
        const text = texts.join("\n") || "(no output)";
        out.push({ role: "tool", tool_call_id: block.tool_use_id, content: block.is_error ? `Error: ${text}` : text });
      } else if (block.type === "text") {
        parts.push({ type: "text", text: block.text });
      } else if (block.type === "image") {
        parts.push(imagePart(block));
      } else {
        parts.push(omitted(block.type));
      }
    }
    if (parts.length) out.push({ role: "user", content: userContent(parts) });
  }
  return out;
}

export function toChatTools(tools: ToolDefinition[]): ChatCompletionTool[] {
  return tools.map((tool) => ({ type: "function", function: { name: tool.name, description: tool.description ?? "", parameters: tool.input_schema } }));
}

interface StreamChunk {
  choices?: Array<{
    delta?: { content?: string | null; tool_calls?: Array<{ index: number; id?: string; function?: { name?: string; arguments?: string } }> };
    finish_reason?: string | null;
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
  error?: { message?: string };
}

function parseArguments(raw: string): unknown {
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return { invalid_arguments: raw };
  }
}

/** Builds the response from a Chat Completions SSE stream, joining tool-call argument chunks by index. */
export async function readCompletionStream(
  body: ReadableStream<Uint8Array>,
  turn: Pick<ModelTurn, "onTextDelta" | "onTextBlock">,
  providerName = "Azure OpenAI",
): Promise<ModelResponse> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let text = "";
  let finish: string | null = null;
  const usage = { input_tokens: 0, output_tokens: 0 };
  const calls = new Map<number, { id: string; name: string; arguments: string }>();
  let done = false;

  const handle = (data: string) => {
    if (data === "[DONE]") {
      done = true;
      return;
    }
    let chunk: StreamChunk;
    try {
      chunk = JSON.parse(data) as StreamChunk;
    } catch {
      return;
    }
    if (chunk.error) throw new AppError(502, `${providerName} stream failed: ${chunk.error.message ?? "unknown error"}`);
    if (chunk.usage) {
      usage.input_tokens = chunk.usage.prompt_tokens ?? 0;
      usage.output_tokens = chunk.usage.completion_tokens ?? 0;
    }
    for (const choice of chunk.choices ?? []) {
      const delta = choice.delta;
      if (delta?.content) {
        if (!text) turn.onTextBlock?.();
        text += delta.content;
        turn.onTextDelta?.(delta.content);
      }
      for (const call of delta?.tool_calls ?? []) {
        const entry = calls.get(call.index) ?? { id: "", name: "", arguments: "" };
        if (call.id) entry.id = call.id;
        if (call.function?.name) entry.name += call.function.name;
        if (call.function?.arguments) entry.arguments += call.function.arguments;
        calls.set(call.index, entry);
      }
      if (choice.finish_reason) finish = choice.finish_reason;
    }
  };

  const flush = (final: boolean) => {
    const frames = buffer.split(/\r?\n\r?\n/);
    buffer = final ? "" : frames.pop() ?? "";
    for (const frame of frames) {
      const data = frame.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
      if (data) handle(data);
    }
  };

  while (!done) {
    const { value, done: ended } = await reader.read();
    if (ended) {
      buffer += decoder.decode();
      flush(true);
      break;
    }
    buffer += decoder.decode(value, { stream: true });
    flush(false);
  }
  await reader.cancel().catch(() => undefined);

  const content: ModelResponse["content"] = [];
  if (finish === "content_filter") text += `${text ? "\n\n" : ""}(The response was blocked by the ${providerName} content filter.)`;
  if (text) content.push({ type: "text", text });
  for (const [index, call] of [...calls.entries()].sort(([a], [b]) => a - b)) {
    content.push({ type: "tool_use", id: call.id || `call_${index}`, name: call.name, input: parseArguments(call.arguments) });
  }
  const stop = calls.size ? "tool_use" : finish === "length" ? "max_tokens" : "end_turn";
  return { content, stop_reason: stop, usage };
}

export async function errorMessage(response: Response): Promise<string> {
  const body = await response.text().catch(() => "");
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string } };
    if (parsed.error?.message) return parsed.error.message;
  } catch {
    // not JSON
  }
  return body.slice(0, 300) || response.statusText;
}

export async function azureError(response: Response, deployment: string): Promise<AppError> {
  const detail = await errorMessage(response);
  if (response.status === 401 || response.status === 403) {
    return new AppError(502, `Azure OpenAI rejected the credentials (${response.status}); check azure_openai.api_key and endpoint: ${detail}`);
  }
  if (response.status === 404) return new AppError(502, `Azure OpenAI deployment "${deployment}" was not found (404); check azure_openai.deployments: ${detail}`);
  if (response.status === 429) {
    const retry = response.headers.get("retry-after");
    return new AppError(429, `Azure OpenAI rate limit reached${retry ? `; try again in ${retry} seconds` : "; try again shortly"}`);
  }
  if (response.status >= 500) return new AppError(502, `Azure OpenAI is unavailable (${response.status}); try again later: ${detail}`);
  return new AppError(502, `AI model request failed (${response.status}): ${detail}`);
}

export class AzureOpenAIProvider implements ModelProvider {
  readonly id = "azure_openai";

  constructor(
    private readonly config: AzureOpenAIConfig | null = azureOpenAIConfig(),
    private readonly fetchImpl: FetchLike = (url, init) => fetch(url, init),
  ) {}

  url(deployment: string): string {
    if (!this.config) throw notConfigured("azure_openai.endpoint / azure_openai.api_key");
    const endpoint = this.config.endpoint.replace(/\/+$/, "");
    return `${endpoint}/openai/deployments/${encodeURIComponent(deployment)}/chat/completions?api-version=${encodeURIComponent(this.config.apiVersion)}`;
  }

  async stream(turn: ModelTurn): Promise<ModelResponse> {
    const url = this.url(turn.model);
    const tools = toChatTools(turn.tools);
    const body = JSON.stringify({
      messages: toChatMessages(turn.system, turn.messages),
      ...(tools.length ? { tools } : {}),
      max_completion_tokens: turn.maxTokens,
      stream: true,
      stream_options: { include_usage: true },
    });
    try {
      const response = await this.fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json", "api-key": this.config!.apiKey },
        body,
        signal: turn.signal,
      });
      if (!response.ok) throw await azureError(response, turn.model);
      if (!response.body) throw new AppError(502, "Azure OpenAI returned an empty response");
      return await readCompletionStream(response.body, turn);
    } catch (error) {
      if (turn.signal?.aborted) throw new AgentStopped("stopped");
      if (error instanceof AppError) throw error;
      throw new AppError(502, `AI model request failed (network): ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
