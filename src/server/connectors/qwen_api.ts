// Qwen connector — route auto :
//   1. DASHSCOPE_API_KEY (clé directe Aliyun)  → dashscope.aliyuncs.com (OpenAI-compat)
//   2. OPENROUTER_API_KEY                       → qwen/qwen3.6-plus
//   3. aucune                                   → mock
//
// Thinking : Qwen3 émet `<think>…</think>` inline dans le contenu ; le client
// partagé extrait ces balises et alimente le champ `thinking`.

import type {
  AskRequest,
  Connector,
  HealthStatus,
  ReplyChunk,
  ReplyHandle,
} from "./types.ts";
import { toRoleMessages } from "./prompt.ts";
import {
  openRouterKey,
  resolveRoute,
  streamOpenAICompatible,
} from "./openrouter_base.ts";

const DIRECT_KEY = process.env.DASHSCOPE_API_KEY || "";
const DIRECT_BASE = "https://dashscope.aliyuncs.com/compatible-mode/v1";
const DIRECT_MODEL = "qwen3.6-plus";
// Refresh 2026-05-29 : qwen3.7-max = dernière version Qwen sur OpenRouter
// (vérifié génération réelle live, > qwen3-max > qwen3.6-plus). Override env.
const OR_MODEL = process.env.QWEN_OPENROUTER_MODEL || "qwen/qwen3.7-max";

function getMockResponse(req: AskRequest, displayName: string): string {
  const sys = (req.system ?? "").toLowerCase();
  const q = req.prompt.trim().slice(0, 180);
  if (sys.includes("critique") || sys.includes("réagis")) {
    return `[${displayName} (Mock)] Qwen réagit : L'implémentation doit respecter la rigueur algorithmique et minimiser la latence sur « ${q} ».`;
  }
  if (sys.includes("synthèse") || sys.includes("juge")) {
    return `[${displayName} (Mock)] Synthèse Qwen : Un consensus se dégage pour l'utilisation d'APIs standardisées et d'interfaces unifiées pour « ${q} ».`;
  }
  return `[${displayName} (Mock)] Réponse simulée de Qwen. Demande : « ${q} ». (aucune clé API)`;
}

export class QwenApiConnector implements Connector {
  readonly id = "qwen_api";
  readonly displayName = "Qwen";
  readonly tier = 1 as const;
  readonly kind = "http";

  requiresManualLogin(): boolean {
    return false;
  }
  supportsGroupDebate(): boolean {
    return true;
  }
  supportsStreaming(): boolean {
    return true;
  }

  async sendMessage(req: AskRequest): Promise<ReplyHandle> {
    return {
      connectorId: this.id,
      internal: {
        messages: toRoleMessages(req, { name: this.displayName, model: OR_MODEL }),
        signal: req.signal,
        req,
      },
    };
  }

  async *fetchReply(handle: ReplyHandle): AsyncIterable<ReplyChunk> {
    const { messages, signal, req } = handle.internal as {
      messages: ReturnType<typeof toRoleMessages>;
      signal?: AbortSignal;
      req: AskRequest;
    };

    const route = resolveRoute({
      directKey: DIRECT_KEY,
      directBaseUrl: DIRECT_BASE,
      directModel: DIRECT_MODEL,
      openRouterModel: OR_MODEL,
      providerLabel: "Qwen",
    });

    if (route.kind === "mock") {
      const mockText = getMockResponse(req, this.displayName);
      for (const token of mockText.split(/(\s+)/)) {
        if (signal?.aborted) return;
        yield { delta: token };
        await new Promise((r) => setTimeout(r, 20));
      }
      return;
    }

    yield* streamOpenAICompatible({
      baseUrl: route.baseUrl,
      apiKey: route.apiKey,
      model: route.model,
      messages,
      signal,
      includeReasoning: true,
      reasoningEffort: "medium",
      title: "boby council-chat / Qwen",
    });
  }

  async healthCheck(): Promise<HealthStatus> {
    if (DIRECT_KEY) {
      return { ok: true, detail: "Qwen API (clé directe DashScope) prête." };
    }
    if (openRouterKey()) {
      return { ok: true, detail: `Qwen via OpenRouter (${OR_MODEL}) prêt.` };
    }
    return {
      ok: false,
      detail: "Qwen: ni DASHSCOPE_API_KEY ni OPENROUTER_API_KEY (mock).",
    };
  }
}
