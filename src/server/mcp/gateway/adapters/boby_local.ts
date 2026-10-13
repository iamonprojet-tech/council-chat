// PR-CLASS-0 - Local boby-code adapter.
//
// REST client for the RunPod vLLM OpenAI-compatible endpoint. The gateway
// safety layer still performs server toggle + scope checks before dispatch.

import type { McpServerId, ToolAdapter, ToolCallResult, ToolSpec } from "../types.ts";
import { assertPublicHttpUrl } from "../../external/ssrf_guard.ts";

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
  private baseUrl: string | null = null;
  private verifiedModel: string | null = null;
  private connected = false;

  async connect(_config?: Record<string, unknown>): Promise<{ ok: boolean; error?: string }> {
    if (_config === undefined) _config = {};
    // Un reconnect ne doit jamais conserver l'autorisation issue d'une sonde
    // précédente pendant que le nouvel endpoint est encore non vérifié.
    this.connected = false;
    this.baseUrl = null;
    this.verifiedModel = null;
    const configured = process.env.BOBY_LOCAL_VLLM_URL?.trim();
    if (!configured) {
      return {
        ok: false,
        error: "BOBY_LOCAL_VLLM_URL non configurée côté serveur — aucune connexion tentée",
      };
    }
    let candidateBaseUrl: string;
    try {
      const url = new URL(configured);
      if (url.protocol !== "https:") throw new Error("HTTPS obligatoire");
      if (url.username || url.password || url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) {
        throw new Error("origine HTTPS seule attendue, sans userinfo, chemin, query ni fragment");
      }
      await assertPublicHttpUrl(url.toString());
      candidateBaseUrl = url.origin;
    } catch (err) {
      this.connected = false;
      return {
        ok: false,
        error: `invalid or non-public BOBY_LOCAL_VLLM_URL: ${(err as Error).message}`,
      };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5_000);
    try {
      const response = await fetch(`${candidateBaseUrl}/v1/models`, {
        signal: controller.signal,
        redirect: "error",
      });
      if (!response.ok) {
        return { ok: false, error: `boby_local probe HTTP ${response.status}` };
      }
      const body = await response.json() as { data?: Array<{ id?: unknown }> };
      const expectedModel = process.env.BOBY_LOCAL_MODEL?.trim() || DEFAULT_MODEL;
      if (!Array.isArray(body?.data) || !body.data.some((model) => model?.id === expectedModel)) {
        return { ok: false, error: `boby_local probe invalide : modèle ${expectedModel} absent` };
      }
      this.baseUrl = candidateBaseUrl;
      this.verifiedModel = expectedModel;
      this.connected = true;
      return { ok: true };
    } catch (err) {
      return { ok: false, error: `boby_local probe failed: ${(err as Error).message}` };
    } finally {
      clearTimeout(timer);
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
    if (!this.baseUrl) {
      this.connected = false;
      return { ok: false, error: "boby_local endpoint absent" };
    }
    const a = args as BobyLocalChatArgs;
    const requestedModel = typeof a.model === "string" ? a.model : this.verifiedModel;
    if (!this.verifiedModel || requestedModel !== this.verifiedModel) {
      return { ok: false, error: "modèle demandé non vérifié par la sonde boby_local" };
    }
    const messages = parseMessages(a);
    if (!messages) {
      return { ok: false, error: "prompt (string) or messages ([{role,content}]) required" };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      // Revalide DNS juste avant chaque effet réseau : une validation réussie
      // au connect ne doit pas rendre un hostname fiable indéfiniment.
      await assertPublicHttpUrl(this.baseUrl);
      const res = await fetch(`${this.baseUrl}/v1/chat/completions`, {
        method: "POST",
        redirect: "error",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: requestedModel,
          messages,
          temperature: asNumber(a.temperature, 0.2, 0, 2),
          max_tokens: Math.floor(asNumber(a.max_tokens, 4096, 1, 16384)),
          stream: false,
        }),
        signal: controller.signal,
      });
      if (!res.ok) {
        return { ok: false, error: `boby_local HTTP ${res.status}` };
      }
      const data = await res.json();
      return { ok: true, data };
    } catch (err) {
      this.connected = false;
      return { ok: false, error: `boby_local fetch failed: ${(err as Error).message}` };
    } finally {
      clearTimeout(timer);
    }
  }
}
