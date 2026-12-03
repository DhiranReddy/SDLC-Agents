import { z } from "zod";
import { audit } from "./audit.js";
import { pool } from "./db.js";
import { AppError, notFound } from "./errors.js";
import { requestJson, type FetchLike } from "./http.js";
import type { AuthenticatedUser } from "./models.js";
import { decryptSecret, encryptSecret } from "./secrets.js";

const modelPageSchema = z.object({
  data: z.array(z.object({ id: z.string().min(1) })),
  has_more: z.boolean(),
  last_id: z.string().nullable(),
});

export interface AnthropicModelConnection {
  models: string[];
  connected_at: string;
}

export async function listAnthropicModels(apiKey: string, fetchImpl?: FetchLike): Promise<string[]> {
  const models: string[] = [];
  let afterId: string | null = null;
  for (let page = 0; page < 10; page += 1) {
    const url = new URL("https://api.anthropic.com/v1/models");
    url.searchParams.set("limit", "1000");
    url.searchParams.set("lifecycle", "active");
    if (afterId) url.searchParams.set("after_id", afterId);
    const response = await requestJson<unknown>("Anthropic", "list available models", url.toString(), {
      headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
      fetchImpl,
    });
    const parsed = modelPageSchema.safeParse(response);
    if (!parsed.success) throw new AppError(502, "Anthropic returned an invalid model catalog");
    models.push(...parsed.data.data.map(({ id }) => id));
    if (!parsed.data.has_more) return [...new Set(models)];
    if (!parsed.data.last_id || parsed.data.last_id === afterId) {
      throw new AppError(502, "Anthropic returned an incomplete model catalog");
    }
    afterId = parsed.data.last_id;
  }
  throw new AppError(502, "Anthropic model catalog contains too many pages");
}

export async function anthropicModelConnection(userId: string): Promise<AnthropicModelConnection | null> {
  const result = await pool.query<{ models: string[]; updated_at: Date }>(
    "SELECT models, updated_at FROM user_model_connections WHERE user_id = $1 AND provider = 'anthropic'",
    [userId],
  );
  const row = result.rows[0];
  return row ? { models: row.models, connected_at: row.updated_at.toISOString() } : null;
}

export async function anthropicApiKey(userId: string): Promise<string | null> {
  const result = await pool.query<{ api_key_ciphertext: string }>(
    "SELECT api_key_ciphertext FROM user_model_connections WHERE user_id = $1 AND provider = 'anthropic'",
    [userId],
  );
  return result.rows[0] ? decryptSecret(result.rows[0].api_key_ciphertext) : null;
}

export async function connectAnthropic(user: AuthenticatedUser, rawKey: string, fetchImpl?: FetchLike): Promise<number> {
  const apiKey = rawKey.trim();
  if (!apiKey || apiKey.length > 512 || /[\r\n]/.test(apiKey)) throw new AppError(400, "Enter a valid Anthropic API key");
  const models = await listAnthropicModels(apiKey, fetchImpl);
  if (!models.length) throw new AppError(502, "Anthropic returned no active models for this API key");
  await pool.query(
    `INSERT INTO user_model_connections (user_id, provider, api_key_ciphertext, models)
     VALUES ($1, 'anthropic', $2, $3)
     ON CONFLICT (user_id, provider) DO UPDATE SET
       api_key_ciphertext = EXCLUDED.api_key_ciphertext, models = EXCLUDED.models, updated_at = now()`,
    [user.id, encryptSecret(apiKey), models],
  );
  await audit(user.org_id, user.email, "model_connection.connect", { provider: "anthropic", model_count: models.length });
  return models.length;
}

export async function disconnectAnthropic(user: AuthenticatedUser): Promise<void> {
  const result = await pool.query("DELETE FROM user_model_connections WHERE user_id = $1 AND provider = 'anthropic'", [user.id]);
  if (!result.rowCount) throw notFound("No Anthropic model connection");
  await audit(user.org_id, user.email, "model_connection.disconnect", { provider: "anthropic" });
}
