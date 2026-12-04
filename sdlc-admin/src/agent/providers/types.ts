import type Anthropic from "@anthropic-ai/sdk";

/** The conversation is always kept in Anthropic's message format; other providers translate at the edge. */
export type MessageParam = Anthropic.Messages.MessageParam;
export type ToolDefinition = Anthropic.Messages.Tool;

export class AgentStopped extends Error {}

export type ProviderId = "anthropic" | "azure_openai" | "openai_compatible" | "huggingface" | "copilot";

export type ToolResultContent = Exclude<Anthropic.Messages.ToolResultBlockParam["content"], string | undefined>;

export interface ModelToolResult {
  content: ToolResultContent;
  is_error: boolean;
  text: string;
}

export interface ModelTurn {
  /** Provider-specific model id (Anthropic model id or Azure deployment name). */
  model: string;
  system: string;
  messages: MessageParam[];
  tools: ToolDefinition[];
  maxTokens: number;
  signal?: AbortSignal;
  /** When set the provider streams and reports text as it is generated. */
  onTextDelta?: (text: string) => void;
  /** Called when a new text block starts while streaming. */
  onTextBlock?: () => void;
  /** Tool execution is supplied by the host so each model uses the same restricted toolbox. */
  callTool?: (name: string, input: unknown) => Promise<ModelToolResult>;
  onToolStart?: (id: string, name: string, input: unknown) => Promise<void> | void;
  onToolCall?: (name: string, input: unknown, result: ModelToolResult, id: string) => Promise<void> | void;
  maxToolCalls?: number;
  maxToolTurns?: number;
}

export type ResponseBlock =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: unknown };

export interface ModelResponse {
  content: ResponseBlock[];
  stop_reason: string | null;
  /** Total tokens for this call, cache reads and writes included. */
  usage: { input_tokens: number; output_tokens: number };
}

export interface ModelProvider {
  /** "fake" is the offline test model (see fake.ts); it is never listed in the model picker. */
  readonly id: ProviderId | "fake";
  /** Runs one model call; throws AgentStopped when aborted and AppError for provider failures. */
  stream(turn: ModelTurn): Promise<ModelResponse>;
}

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<Response>;
