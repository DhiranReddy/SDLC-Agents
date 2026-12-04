import { settings } from "../config.js";
import { AppError, notConfigured } from "../errors.js";
import { requestJson, type FetchLike } from "../http.js";
import { toText, type NotificationMessage } from "./message.js";

export async function telegramRequest<T>(method: "getMe" | "setWebhook" | "sendMessage", body: unknown, fetchImpl?: FetchLike): Promise<T> {
  if (!settings.TELEGRAM_BOT_TOKEN) throw notConfigured("telegram.bot_token");
  const response = await requestJson<{ ok: boolean; result: T; error_code?: number }>(
    "Telegram", method, `https://api.telegram.org/bot${settings.TELEGRAM_BOT_TOKEN}/${method}`, { json: body, fetchImpl },
  );
  if (!response.ok) throw new AppError(502, `Telegram rejected ${method}${response.error_code ? ` (${response.error_code})` : ""}; check the bot configuration and chat access.`);
  return response.result;
}

export async function sendTelegram(chatId: string, message: NotificationMessage, fetchImpl?: FetchLike): Promise<void> {
  await telegramRequest("sendMessage", {
    chat_id: chatId,
    text: toText(message).slice(0, 4000).replace(/[\uD800-\uDBFF]$/, ""),
    link_preview_options: { is_disabled: true },
  }, fetchImpl);
}
