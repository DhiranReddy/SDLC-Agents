import type Anthropic from "@anthropic-ai/sdk";
import { settings } from "../../config.js";
import { AnthropicProvider } from "./anthropic.js";
import { AzureOpenAIProvider } from "./azure-openai.js";
import type { FetchLike, ModelProvider, ProviderId } from "./types.js";

export * from "./types.js";
export { AnthropicProvider, anthropic } from "./anthropic.js";
export { AzureOpenAIProvider, azureDeployments, azureOpenAIConfig } from "./azure-openai.js";

export const AZURE_PREFIX = "azure:";

/** Picker ids: Anthropic models keep their plain id, Azure OpenAI deployments are `azure:<deployment>`. */
export function parseModelId(id: string): { provider: ProviderId; model: string } {
  return id.startsWith(AZURE_PREFIX) ? { provider: "azure_openai", model: id.slice(AZURE_PREFIX.length) } : { provider: "anthropic", model: id };
}

export interface ProviderOverrides {
  anthropicClient?: Pick<Anthropic, "messages">;
  fetch?: FetchLike;
}

export function selectProvider(id: string, overrides: ProviderOverrides = {}): { provider: ModelProvider; model: string; maxTokens: number } {
  const { provider, model } = parseModelId(id);
  return provider === "azure_openai"
    ? { provider: new AzureOpenAIProvider(undefined, overrides.fetch), model, maxTokens: settings.AZURE_OPENAI_MAX_OUTPUT_TOKENS }
    : { provider: new AnthropicProvider(overrides.anthropicClient), model, maxTokens: settings.ANTHROPIC_MAX_OUTPUT_TOKENS };
}
