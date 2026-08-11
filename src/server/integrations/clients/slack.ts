// PR-OMEGA PR-3 — Client minimal Slack Web API.
//
// Endpoints utilisés :
//   POST https://slack.com/api/chat.postMessage
//   GET  https://slack.com/api/conversations.list
//   GET  https://slack.com/api/auth.test  (test creds)

const BASE = "https://slack.com/api";

interface SlackResponse {
  ok: boolean;
  error?: string;
  [k: string]: unknown;
}

async function slackCall(
  token: string,
  path: string,
  init: { method: "GET" | "POST"; body?: Record<string, unknown> } = { method: "GET" },
  onEffectStarted?: () => void,
): Promise<SlackResponse> {
  const isPost = init.method === "POST";
  const url = isPost ? `${BASE}/${path}` : `${BASE}/${path}`;
  const body = isPost ? JSON.stringify(init.body ?? {}) : undefined;
  const signal = AbortSignal.timeout(15_000);
  onEffectStarted?.();
  const res = await fetch(url, {
    method: init.method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(isPost ? { "Content-Type": "application/json; charset=utf-8" } : {}),
    },
    body,
    signal,
  });
  if (!res.ok) {
    return { ok: false, error: `HTTP ${res.status}` };
  }
  return (await res.json()) as SlackResponse;
}

export async function authTest(token: string): Promise<SlackResponse> {
  return slackCall(token, "auth.test", { method: "POST" });
}

export async function postMessage(
  token: string,
  args: { channel: string; text: string; thread_ts?: string },
  onEffectStarted?: () => void,
): Promise<SlackResponse> {
  if (!args.channel || !args.text) {
    return { ok: false, error: "channel + text requis" };
  }
  return slackCall(token, "chat.postMessage", {
    method: "POST",
    body: {
      channel: args.channel,
      text: args.text,
      ...(args.thread_ts ? { thread_ts: args.thread_ts } : {}),
    },
  }, onEffectStarted);
}

export async function listChannels(
  token: string,
  args: { types?: string; limit?: number } = {},
  onEffectStarted?: () => void,
): Promise<SlackResponse> {
  const params = new URLSearchParams({
    types: args.types ?? "public_channel,private_channel",
    limit: String(Math.min(1000, Math.max(1, args.limit ?? 200))),
  });
  return slackCall(token, `conversations.list?${params.toString()}`, undefined, onEffectStarted);
}
