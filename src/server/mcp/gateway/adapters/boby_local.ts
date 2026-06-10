// PR-CLASS-0 - Local boby-code adapter.
//
// REST client for the RunPod vLLM OpenAI-compatible endpoint. The gateway
// safety layer still performs server toggle + scope checks before dispatch.

import type { McpServerId, ToolAdapter, ToolCallResult, ToolSpec } from "../types.ts";

const DEFAULT_VLLM_URL = "http://213.173.111.111:8000";
const DEFAULT_MODEL = "boby-code";
const TIMEOUT_MS = 120_000;

interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

interface BobyLocalChatArgs {
  prompt?: unknown;
  messages?: unknown;
  model?: unknown;
  temperature?: unknown;
  max_tokens?: unknown;
}

function asNumber(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function parseMessages(args: BobyLocalChatArgs): ChatMessage[] | null {
  if (Array.isArray(args.messages)) {
    const out: ChatMessage[] = [];
    for (const item of args.messages) {
      if (!item || typeof item !== "object") return null;
      const role = (item as { role?: unknown }).role;
      const content = (item as { content?: unknown }).content;
      if ((role !== "system" && role !== "user" && role !== "assistant") || typeof content !== "string") {
        return null;
      }
      out.push({ role, content });
    }
    return out.length > 0 ? out : null;
  }
  if (typeof args.prompt === "string" && args.prompt.trim().length > 0) {
    return [{ role: "user", content: args.prompt }];
  }
  return null;
}

export class BobyLocalAdapter implements ToolAdapter {
  readonly id = "boby_local" as McpServerId;
  private baseUrl: string = DEFAULT_VLLM_URL;
  private connected = false;

  async connect(config: Record<string, unknown> = {}): Promise<{ ok: boolean; error?: string }> {
    const configured = typeof config.baseUrl === "string"
      ? config.baseUrl
      : process.env.BOBY_LOCAL_VLLM_URL ?? DEFAULT_VLLM_URL;
    try {
      const url = new URL(configured);
      this.baseUrl = url.toString().replace(/\/$/, "");
      this.connected = true;
      return { ok: true };
    } catch {
      this.connected = false;
      return { ok: false, error: `invalid BOBY_LOCAL_VLLM_URL: ${configured}` };
    }
  }

  isConnected(): boolean {
    return this.connected;
  }

  listTools(): ToolSpec[] {
    return [
      {
        name: "boby_local.chat",
        description: "Complétion de chat via le LoRA local boby-code servi par vLLM",
        requiredScopes: ["llm:local"],
      },
    ];
  }

  async call(tool: string, args: Record<string, unknown>): Promise<ToolCallResult> {
    if (tool !== "boby_local.chat") {
      return { ok: false, error: `unknown tool "${tool}" for boby_local adapter` };
    }
    if (!this.connected) {
      return { ok: false, error: "boby_local adapter not connected" };
    }
    const a = args as BobyLocalChatArgs;
    const messages = parseMessages(a);
    if (!messages) {
      return { ok: false, error: "prompt (string) or messages ([{role,content}]) required" };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(`${this.baseUrl}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: typeof a.model === "string" ? a.model : process.env.BOBY_LOCAL_MODEL ?? DEFAULT_MODEL,
          messages,
          temperature: asNumber(a.temperature, 0.2, 0, 2),
          max_tokens: Math.floor(asNumber(a.max_tokens, 4096, 1, 16384)),
          stream: false,
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!res.ok) {
        const txt = await res.text().catch(() => "");
        return { ok: false, error: `boby_local HTTP ${res.status}: ${txt.slice(0, 500)}` };
      }
      const data = await res.json();
      return { ok: true, data };
    } catch (err) {
      clearTimeout(timer);
      return { ok: false, error: `boby_local fetch failed: ${(err as Error).message}` };
    }
  }
}
