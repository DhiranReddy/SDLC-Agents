import { getAccessToken, listConnections } from "../connections/service.js";
import { AppError } from "../errors.js";
import { anthropicApiKey } from "../model-connections.js";
import { parseModelId, useFakeProvider } from "./providers/index.js";

/** Resolve current credentials at execution time, never persist them on jobs or runs. */
export async function modelCredentials(userId: string | null, model: string) {
  if (useFakeProvider(model)) return {};
  const provider = parseModelId(model).provider;
  if (provider === "anthropic" && userId) {
    return { anthropicApiKey: (await anthropicApiKey(userId)) ?? undefined };
  }
  if (provider === "copilot") {
    if (!userId) throw new AppError(412, "The run requester is no longer available; start a new run with a connected Copilot account");
    const github = (await listConnections(userId)).find((connection) => connection.provider === "github");
    if (!github) throw new AppError(412, "Connect GitHub before using a Copilot model");
    return { copilotToken: (await getAccessToken(github.id)).token };
  }
  return {};
}
