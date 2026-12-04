import { settings } from "../config.js";
import { badRequest } from "../errors.js";
import {
  AZURE_PREFIX, azureDeployments, COPILOT_PREFIX, copilotModels, isRemovedModelId, OPENAI_COMPATIBLE_PREFIX,
  openAICompatibleModels, parseModelId, type ProviderId,
} from "../agent/providers/index.js";
import { getAccessToken, listConnections } from "../connections/service.js";
import { anthropicModelConnection } from "../model-connections.js";

export interface ToolGroup {
  id: string;
  label: string;
  description: string;
  /** Tools on the sdlc-platform MCP server that belong to this group. */
  tools: string[];
}

/** Capabilities of the built-in sdlc-platform MCP server, grouped so users can switch them on and off per chat. */
export const TOOL_GROUPS: ToolGroup[] = [
  { id: "tickets", label: "Tickets", description: "Read Jira and Azure Boards tickets", tools: ["get_ticket"] },
  { id: "fixes", label: "Fix runs", description: "Start, retry, track and cancel fixes; push prepared fixes; prepare pull request approval; close pull requests", tools: ["propose_plan", "start_fix", "retry_fix", "get_run_status", "list_my_runs", "push_prepared_fix", "raise_pull_request", "close_pull_request", "cancel_fix"] },
  { id: "projects", label: "Projects", description: "List projects, browse repositories and onboard new ones", tools: ["list_projects", "get_project", "list_repositories", "onboard_project", "connect_ticket_system"] },
  { id: "accounts", label: "Accounts", description: "Check and connect GitHub, Azure DevOps and Atlassian", tools: ["list_connections", "connect_account"] },
  { id: "notifications", label: "Notifications", description: "Manage Slack, Teams and email updates", tools: ["list_notification_channels", "add_notification_channel", "test_notification_channel"] },
];

export const PLATFORM_SERVER = {
  id: "sdlc-platform",
  label: "SDLC platform",
  description: "Built-in MCP server the agent uses to act on your workspace",
};

export interface ChatModel {
  id: string;
  label: string;
  is_default: boolean;
  provider: ProviderId;
}

export interface ChatModelConnections {
  anthropic: { connected: boolean; model_count: number };
  github_copilot: { connected: boolean; account_name: string | null; model_count: number; error: string | null };
}

function anthropicLabel(id: string): string {
  const words: string[] = [];
  for (const part of id.split(/[-_]/).filter(Boolean)) {
    const previous = words[words.length - 1];
    if (/^\d+$/.test(part) && previous && /^\d+(\.\d+)*$/.test(previous)) words[words.length - 1] = `${previous}.${part}`;
    else words.push(/^\d/.test(part) ? part : part[0].toUpperCase() + part.slice(1));
  }
  return words.join(" ");
}

/** "gpt-4o" -> "GPT-4o", "gpt-35-turbo" -> "GPT-3.5 Turbo", "o3-mini" -> "o3 Mini" */
function deploymentLabel(deployment: string): string {
  const parts = deployment.split(/[-_\s]/).filter(Boolean);
  if (!parts.length) return deployment;
  const words: string[] = [];
  if (/^gpt$/i.test(parts[0]) && parts[1]) {
    words.push(`GPT-${parts[1] === "35" ? "3.5" : parts[1]}`);
    parts.splice(0, 2);
  }
  for (const part of parts) {
    if (/^gpt/i.test(part)) words.push(`GPT${part.slice(3)}`);
    else if (/^(o\d|\d)/.test(part)) words.push(part);
    else words.push(part[0].toUpperCase() + part.slice(1));
  }
  return words.join(" ");
}

/** "nvidia/nemotron-3.5-super-vl-120b-a12b" -> "nemotron-3.5-super-vl-120b-a12b": the id after the vendor prefix. */
function catalogLabel(model: string): string {
  return model.slice(model.lastIndexOf("/") + 1);
}

/**
 * "claude-opus-5" -> "Claude Opus 5", "claude-sonnet-4-5" -> "Claude Sonnet 4.5", "azure:gpt-4o" -> "GPT-4o (Azure)",
 * "oc:nvidia/nemotron-x" -> "nemotron-x (NVIDIA)" with openai_compatible.name = NVIDIA
 */
export function modelLabel(id: string, compatibleName = settings.OPENAI_COMPATIBLE_NAME): string {
  const { provider, model } = parseModelId(id);
  if (provider === "openai_compatible") return `${catalogLabel(model)} (${compatibleName})`;
  if (provider === "copilot") return `${model} (GitHub Copilot)`;
  return provider === "azure_openai" ? `${deploymentLabel(model)} (Azure)` : anthropicLabel(model);
}

/**
 * Models offered in chat: the default (AGENT_CHAT_MODEL, else ANTHROPIC_MODEL) and ANTHROPIC_CHAT_MODELS, listed even
 * without an API key, then configured Azure (`azure:<deployment>`) and NVIDIA-compatible (`oc:<model>`) models.
 */
export function chatModels(
  defaultModel = settings.AGENT_CHAT_MODEL ?? settings.ANTHROPIC_MODEL,
  extra: string[] = settings.ANTHROPIC_CHAT_MODELS,
  deployments: string[] = azureDeployments(),
  compatible: string[] = openAICompatibleModels(),
  copilot: Array<{ id: string; label: string }> = [],
): ChatModel[] {
  const firstCompatible = compatible.find((item) => item.trim())?.trim();
  const firstDeployment = deployments.find((item) => item.trim())?.trim();
  const resolvedDefault = isRemovedModelId(defaultModel)
    ? firstCompatible
      ? `${OPENAI_COMPATIBLE_PREFIX}${firstCompatible}`
      : firstDeployment
        ? `${AZURE_PREFIX}${firstDeployment}`
        : settings.ANTHROPIC_MODEL
    : defaultModel;
  const ids = [
    resolvedDefault,
    ...extra.map((item) => item.trim()).filter((item) => item && !item.startsWith(AZURE_PREFIX) && !item.startsWith(OPENAI_COMPATIBLE_PREFIX) && !isRemovedModelId(item) && !item.startsWith(COPILOT_PREFIX)),
    ...deployments.map((item) => item.trim()).filter(Boolean).map((item) => `${AZURE_PREFIX}${item}`),
    ...compatible.map((item) => item.trim()).filter(Boolean).map((item) => `${OPENAI_COMPATIBLE_PREFIX}${item}`),
  ];
  const models = [...new Set(ids.filter((id) => !isRemovedModelId(id)))].map((id) => ({ id, label: modelLabel(id), is_default: id === resolvedDefault, provider: parseModelId(id).provider }));
  for (const item of copilot) {
    const id = `${COPILOT_PREFIX}${item.id}`;
    if (!models.some((model) => model.id === id)) models.push({ id, label: `${item.label} (GitHub Copilot)`, is_default: id === defaultModel, provider: "copilot" });
  }
  return models;
}

export async function chatModelsForUser(userId: string): Promise<{ models: ChatModel[]; connections: ChatModelConnections }> {
  const [anthropic, connections] = await Promise.all([
    anthropicModelConnection(userId),
    listConnections(userId),
  ]);
  const github = connections.find((connection) => connection.provider === "github");
  let copilot: Array<{ id: string; label: string }> = [];
  let copilotError: string | null = null;
  if (github) {
    try {
      const { token } = await getAccessToken(github.id);
      copilot = (await copilotModels(token))
        .filter((model) => model.id.trim())
        .map((model) => ({ id: model.id, label: model.name || model.id }));
      if (!copilot.length) copilotError = "No Copilot models are available for this account.";
    } catch {
      copilotError = "Could not load Copilot models. Reconnect GitHub or check your Copilot subscription.";
    }
  }
  const configuredDefault = settings.AGENT_CHAT_MODEL ?? settings.ANTHROPIC_MODEL;
  const anthropicModels = anthropic?.models ?? settings.ANTHROPIC_CHAT_MODELS;
  const defaultModel = isRemovedModelId(configuredDefault)
    ? anthropic?.models[0] ?? configuredDefault
    : anthropic && parseModelId(configuredDefault).provider === "anthropic" && !anthropic.models.includes(configuredDefault)
      ? anthropic.models[0]
      : configuredDefault;
  return {
    models: chatModels(defaultModel, anthropicModels, undefined, undefined, copilot),
    connections: {
      anthropic: { connected: Boolean(anthropic), model_count: anthropic?.models.length ?? 0 },
      github_copilot: {
        connected: Boolean(github),
        account_name: github?.account_name ?? null,
        model_count: copilot.length,
        error: copilotError,
      },
    },
  };
}

export interface ResolvedChatOptions {
  model: string;
  /** Allowed tool names, or null when every tool is enabled. */
  allowed_tools: Set<string> | null;
  disabled_groups: ToolGroup[];
}

/** Validates the user's model and tool-group choices against what the server offers. */
export function resolveChatOptions(
  input: { model?: string; tool_groups?: string[] },
  models: ChatModel[] = chatModels(),
): ResolvedChatOptions {
  const model = input.model ?? models.find((item) => item.is_default)?.id ?? models[0].id;
  if (!models.some((item) => item.id === model)) throw badRequest(`Model ${model} is not available`);
  if (!input.tool_groups) return { model, allowed_tools: null, disabled_groups: [] };
  const unknown = input.tool_groups.filter((id) => !TOOL_GROUPS.some((group) => group.id === id));
  if (unknown.length) throw badRequest(`Unknown tool groups: ${unknown.join(", ")}`);
  const enabled = TOOL_GROUPS.filter((group) => input.tool_groups!.includes(group.id));
  return {
    model,
    allowed_tools: new Set(enabled.flatMap((group) => group.tools)),
    disabled_groups: TOOL_GROUPS.filter((group) => !enabled.includes(group)),
  };
}
