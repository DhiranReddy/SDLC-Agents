import { settings, type Settings } from "../../config.js";
import { AppError, notConfigured } from "../../errors.js";
import { errorMessage, readCompletionStream, toChatMessages, toChatTools } from "./azure-openai.js";
import { AgentStopped, type FetchLike, type ModelProvider, type ModelResponse, type ModelTurn, type ProviderId } from "./types.js";

const HUGGINGFACE_BASE_URL = "https://router.huggingface.co/v1";

export interface OpenAICompatibleConfig {
  name: string;
  baseUrl: string;
  apiKey: string;
  temperature?: number;
  topP?: number;
  chatTemplateKwargs?: {
    enable_thinking?: boolean;
    force_nonempty_content?: boolean;
  };
  settingsPrefix?: string;
}

export function openAICompatibleConfig(source: Settings = settings): OpenAICompatibleConfig | null {
  if (!source.OPENAI_COMPATIBLE_BASE_URL || !source.OPENAI_COMPATIBLE_API_KEY) return null;
  const chatTemplateKwargs = {
    ...(source.OPENAI_COMPATIBLE_ENABLE_THINKING === undefined ? {} : { enable_thinking: source.OPENAI_COMPATIBLE_ENABLE_THINKING }),
    ...(source.OPENAI_COMPATIBLE_FORCE_NONEMPTY_CONTENT === undefined ? {} : { force_nonempty_content: source.OPENAI_COMPATIBLE_FORCE_NONEMPTY_CONTENT }),
  };
  return {
    name: source.OPENAI_COMPATIBLE_NAME,
    baseUrl: source.OPENAI_COMPATIBLE_BASE_URL,
    apiKey: source.OPENAI_COMPATIBLE_API_KEY,
    temperature: source.OPENAI_COMPATIBLE_TEMPERATURE,
    topP: source.OPENAI_COMPATIBLE_TOP_P,
    settingsPrefix: "openai_compatible",
    ...(Object.keys(chatTemplateKwargs).length ? { chatTemplateKwargs } : {}),
  };
}

/** Models offered in the picker: only when the base URL, key and model list are all set. */
export function openAICompatibleModels(source: Settings = settings): string[] {
  return openAICompatibleConfig(source) ? source.OPENAI_COMPATIBLE_MODELS.map((item) => item.trim()).filter(Boolean) : [];
}

export function huggingFaceConfig(source: Settings = settings): OpenAICompatibleConfig | null {
  const apiKey = source.HUGGINGFACE_API_KEY?.trim();
  if (!apiKey) return null;
  return {
    name: "Hugging Face",
    baseUrl: source.HUGGINGFACE_BASE_URL?.trim() || HUGGINGFACE_BASE_URL,
    apiKey,
    settingsPrefix: "huggingface",
  };
}

export function huggingFaceModels(source: Settings = settings): string[] {
  return huggingFaceConfig(source) ? source.HUGGINGFACE_MODELS.map((item) => item.trim()).filter(Boolean) : [];
}

export async function openAICompatibleError(response: Response, name: string, model: string, settingsPrefix = "openai_compatible"): Promise<AppError> {
  const detail = await errorMessage(response);
  if (response.status === 401 || response.status === 403) {
    return new AppError(502, `${name} rejected the API key (${response.status}); check ${settingsPrefix}.api_key: ${detail}`);
  }
  if (response.status === 404) return new AppError(502, `${name} model "${model}" was not found (404); check ${settingsPrefix}.models: ${detail}`);
  if (response.status === 429) {
    const retry = response.headers.get("retry-after");
    return new AppError(429, `${name} rate limit reached${retry ? `; try again in ${retry} seconds` : "; try again shortly"}`);
  }
  if (response.status >= 500) return new AppError(502, `${name} is unavailable (${response.status}); try again later: ${detail}`);
  return new AppError(502, `AI model request failed (${response.status}): ${detail}`);
}

const RETRYABLE = new Set([429, 502, 503, 504]);
const MAX_ATTEMPTS = 5;

function retryDelayMs(response: Response, attempt: number): number {
  const header = Number(response.headers.get("retry-after"));
  return Math.min(Number.isFinite(header) && header > 0 ? header * 1000 : 2000 * 2 ** attempt, 60_000);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new AgentStopped("stopped"));
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new AgentStopped("stopped"));
    }, { once: true });
  });
}

export class OpenAICompatibleProvider implements ModelProvider {
  constructor(
    private readonly config: OpenAICompatibleConfig | null = openAICompatibleConfig(),
    private readonly fetchImpl: FetchLike = (url, init) => fetch(url, init),
    private readonly delay: (ms: number, signal?: AbortSignal) => Promise<void> = sleep,
    readonly id: ProviderId = "openai_compatible",
  ) {}

  async stream(turn: ModelTurn): Promise<ModelResponse> {
    const settingsPrefix = this.config?.settingsPrefix ?? (this.id === "huggingface" ? "huggingface" : "openai_compatible");
    if (!this.config) throw notConfigured(`${settingsPrefix}.api_key`);
    const { name, baseUrl, apiKey, temperature, topP, chatTemplateKwargs } = this.config;
    const tools = toChatTools(turn.tools);
    const body = JSON.stringify({
      model: turn.model,
      messages: toChatMessages(turn.system, turn.messages),
      ...(tools.length ? { tools } : {}),
      ...(tools.length && chatTemplateKwargs ? { chat_template_kwargs: chatTemplateKwargs } : {}),
      ...(temperature !== undefined ? { temperature } : {}),
      ...(topP !== undefined ? { top_p: topP } : {}),
      max_tokens: turn.maxTokens,
      stream: true,
      stream_options: { include_usage: true },
    });
    try {
      for (let attempt = 0; ; attempt++) {
        const response = await this.fetchImpl(`${baseUrl.replace(/\/+$/, "")}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "text/event-stream", authorization: `Bearer ${apiKey}` },
          body,
          signal: turn.signal,
        });
        if (response.ok) {
          if (!response.body) throw new AppError(502, `${name} returned an empty response`);
          return await readCompletionStream(response.body, turn, name);
        }
        // Free tiers are rate limited; back off and retry before giving up.
        if (RETRYABLE.has(response.status) && attempt < MAX_ATTEMPTS - 1) {
          await response.body?.cancel().catch(() => undefined);
          await this.delay(retryDelayMs(response, attempt), turn.signal);
          continue;
        }
        throw await openAICompatibleError(response, name, turn.model, settingsPrefix);
      }
    } catch (error) {
      if (turn.signal?.aborted || error instanceof AgentStopped) throw new AgentStopped("stopped");
      if (error instanceof AppError) throw error;
      throw new AppError(502, `AI model request failed (network): ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
