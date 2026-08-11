// PR-OMEGA PR-3 — Client minimal Telegram Bot API.

const BASE = "https://api.telegram.org";

interface TelegramResponse {
  ok: boolean;
  description?: string;
  result?: unknown;
}

async function tgCall(
  token: string,
  method: string,
  body?: Record<string, unknown>,
  onEffectStarted?: () => void,
): Promise<TelegramResponse> {
  const serializedBody = body ? JSON.stringify(body) : undefined;
  const signal = AbortSignal.timeout(15_000);
  onEffectStarted?.();
  const res = await fetch(`${BASE}/bot${token}/${method}`, {
    method: body ? "POST" : "GET",
    headers: body ? { "Content-Type": "application/json" } : {},
    body: serializedBody,
    signal,
  });
  if (!res.ok) {
    return { ok: false, description: `HTTP ${res.status}` };
  }
  return (await res.json()) as TelegramResponse;
}

export async function getMe(token: string): Promise<TelegramResponse> {
  return tgCall(token, "getMe");
}

export async function sendMessage(
  token: string,
  args: { chat_id: string | number; text: string; parse_mode?: "Markdown" | "HTML" },
  onEffectStarted?: () => void,
): Promise<TelegramResponse> {
  if (!args.chat_id || !args.text) {
    return { ok: false, description: "chat_id + text requis" };
  }
  return tgCall(token, "sendMessage", {
    chat_id: args.chat_id,
    text: args.text,
    ...(args.parse_mode ? { parse_mode: args.parse_mode } : {}),
  }, onEffectStarted);
}
