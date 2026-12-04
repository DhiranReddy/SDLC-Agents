import type Anthropic from "@anthropic-ai/sdk";
import { settings } from "../../config.js";
import { modelCalls, modelTokens } from "../../observability/metrics.js";
import { setSpanAttributes, withSpan } from "../../observability/tracing.js";
import { AnthropicProvider } from "./anthropic.js";
import { AzureOpenAIProvider } from "./azure-openai.js";
import { FAKE_PREFIX, FakeProvider } from "./fake.js";
import { huggingFaceConfig, OpenAICompatibleProvider } from "./openai-compatible.js";
import { CopilotProvider } from "./copilot.js";
import { AgentStopped, type FetchLike, type ModelProvider, type ProviderId } from "./types.js";

export * from "./types.js";
export { AnthropicProvider, anthropic } from "./anthropic.js";
export { AzureOpenAIProvider, azureDeployments, azureOpenAIConfig } from "./azure-openai.js";
export { FAKE_PREFIX, FakeProvider } from "./fake.js";
export { OpenAICompatibleProvider, huggingFaceConfig, huggingFaceModels, openAICompatibleConfig, openAICompatibleModels } from "./openai-compatible.js";
export { CopilotProvider, copilotModels } from "./copilot.js";

export const AZURE_PREFIX = "azure:";
export const OPENAI_COMPATIBLE_PREFIX = "oc:";
export const HUGGINGFACE_PREFIX = "hf:";
export const COPILOT_PREFIX = "copilot:";

/** Picker ids: Anthropic models keep their plain id; hosted deployments use a provider prefix. */
export function parseModelId(id: string): { provider: ProviderId; model: string } {
  if (id.startsWith(AZURE_PREFIX)) return { provider: "azure_openai", model: id.slice(AZURE_PREFIX.length) };
  if (id.startsWith(OPENAI_COMPATIBLE_PREFIX)) return { provider: "openai_compatible", model: id.slice(OPENAI_COMPATIBLE_PREFIX.length) };
  if (id.startsWith(HUGGINGFACE_PREFIX)) return { provider: "huggingface", model: id.slice(HUGGINGFACE_PREFIX.length) };
  if (id.startsWith(COPILOT_PREFIX)) return { provider: "copilot", model: id.slice(COPILOT_PREFIX.length) };
  return { provider: "anthropic", model: id };
}

export interface ProviderOverrides {
  anthropicClient?: Pick<Anthropic, "messages">;
  anthropicApiKey?: string;
  copilotToken?: string;
  fetch?: FetchLike;
}

/**
 * The offline fake model (development and end-to-end tests only): AGENT_PROVIDER=fake routes every model to it, or pick a
 * `fake:<name>` model id. Refused in production.
 */
export function useFakeProvider(id: string, env: NodeJS.ProcessEnv = process.env, environment: string = settings.ENVIRONMENT): boolean {
  const requested = env.AGENT_PROVIDER?.trim().toLowerCase() === "fake" || id.startsWith(FAKE_PREFIX);
  if (requested && (environment === "production" || env.NODE_ENV === "production")) {
    throw new Error("The fake model provider (AGENT_PROVIDER=fake or a fake: model) is not available in production");
  }
  return requested;
}

export function selectProvider(id: string, overrides: ProviderOverrides = {}): { provider: ModelProvider; model: string; maxTokens: number } {
  if (useFakeProvider(id)) {
    return { provider: new FakeProvider(), model: id.startsWith(FAKE_PREFIX) ? id.slice(FAKE_PREFIX.length) : id, maxTokens: settings.ANTHROPIC_MAX_OUTPUT_TOKENS };
  }
  const { provider, model } = parseModelId(id);
  if (provider === "openai_compatible") {
    return { provider: instrumented(new OpenAICompatibleProvider(undefined, overrides.fetch)), model, maxTokens: settings.OPENAI_COMPATIBLE_MAX_OUTPUT_TOKENS };
  }
  if (provider === "huggingface") {
    return { provider: instrumented(new OpenAICompatibleProvider(huggingFaceConfig(), overrides.fetch, undefined, "huggingface")), model, maxTokens: settings.HUGGINGFACE_MAX_OUTPUT_TOKENS };
  }
  if (provider === "copilot") {
    if (!overrides.copilotToken) throw new Error("Connect GitHub Copilot before selecting a Copilot model");
    return { provider: instrumented(new CopilotProvider(overrides.copilotToken)), model, maxTokens: settings.ANTHROPIC_MAX_OUTPUT_TOKENS };
  }
  return provider === "azure_openai"
    ? { provider: instrumented(new AzureOpenAIProvider(undefined, overrides.fetch)), model, maxTokens: settings.AZURE_OPENAI_MAX_OUTPUT_TOKENS }
    : { provider: instrumented(new AnthropicProvider(overrides.anthropicClient, overrides.anthropicApiKey)), model, maxTokens: settings.ANTHROPIC_MAX_OUTPUT_TOKENS };
}

/** Counts calls and tokens per provider and wraps each call in a tracing span. */
export function instrumented<T extends ModelProvider>(provider: T): T {
  const stream = provider.stream.bind(provider);
  provider.stream = async (turn) => {
    try {
      const response = await withSpan(`model ${provider.id}`, {
        "model.provider": provider.id, "model.name": turn.model,
        "langsmith.span.kind": "llm", "gen_ai.system": provider.id, "gen_ai.request.model": turn.model,
      }, async () => {
        const result = await stream(turn);
        setSpanAttributes({
          "gen_ai.usage.input_tokens": result.usage.input_tokens,
          "gen_ai.usage.output_tokens": result.usage.output_tokens,
          "gen_ai.usage.total_tokens": result.usage.input_tokens + result.usage.output_tokens,
        });
        return result;
      });
      modelCalls.inc({ provider: provider.id, outcome: "ok" });
      modelTokens.inc({ provider: provider.id, direction: "input" }, response.usage.input_tokens);
      modelTokens.inc({ provider: provider.id, direction: "output" }, response.usage.output_tokens);
      return response;
    } catch (error) {
      modelCalls.inc({ provider: provider.id, outcome: error instanceof AgentStopped ? "stopped" : "error" });
      throw error;
    }
  };
  return provider;
}
