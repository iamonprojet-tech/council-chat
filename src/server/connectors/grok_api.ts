// Grok connector — route auto :
//   1. XAI_API_KEY (clé directe xAI)        → api.x.ai
//   2. OPENROUTER_API_KEY                    → x-ai/grok-4.20
//   3. aucune                                → mock
//
// Thinking : Grok-4 expose un champ `reasoning` natif côté OpenRouter ; capté
// par le client partagé.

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

const DIRECT_KEY = process.env.XAI_API_KEY || "";
const DIRECT_BASE = "https://api.x.ai/v1";
const DIRECT_MODEL = "grok-4.3";
// Refresh 2026-05-29 (catalogue OpenRouter live) : grok-4.3 > grok-4.20.
// Override possible via env.
const OR_MODEL = process.env.GROK_OPENROUTER_MODEL || "x-ai/grok-4.3";

function getMockResponse(req: AskRequest, displayName: string): string {
  const sys = (req.system ?? "").toLowerCase();
  const q = req.prompt.trim().slice(0, 180);
  if (sys.includes("critique") || sys.includes("réagis")) {
    return `[${displayName} (Mock)] Grok critique : L'analyse manque d'audace. Sur « ${q} », il faut explorer les solutions non conventionnelles mais robustes.`;
  }
  if (sys.includes("synthèse") || sys.includes("juge")) {
    return `[${displayName} (Mock)] Synthèse Grok : La solution optimale réside dans un équilibre entre performance et lisibilité du code. Question : « ${q} ».`;
  }
  return `[${displayName} (Mock)] Réponse simulée de Grok. Demande : « ${q} ». (aucune clé API)`;
}

export class GrokApiConnector implements Connector {
  readonly id = "grok_api";
  readonly displayName = "Grok";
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
      providerLabel: "Grok",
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
      reasoningEffort: "high",
      title: "boby council-chat / Grok",
    });
  }

  async healthCheck(): Promise<HealthStatus> {
    if (DIRECT_KEY) {
      return { ok: true, detail: "Grok API (clé directe xAI) prête." };
    }
    if (openRouterKey()) {
      return { ok: true, detail: `Grok via OpenRouter (${OR_MODEL}) prêt.` };
    }
    return {
      ok: false,
      detail: "Grok: ni XAI_API_KEY ni OPENROUTER_API_KEY (mock).",
    };
  }
}
