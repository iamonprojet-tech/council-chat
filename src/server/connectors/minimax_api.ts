// MiniMax connector — route OpenRouter (remplace Llama/Hermes le 30-mai, décision
// Bibi : Llama hallucinait des tool_id + son propre modèle).
//
// Modèle : minimax/minimax-m3 — la plus récente de la lignée MiniMax au 4-juin
// (m2 → 2.1 → 2.5 → 2.7 → m3, vérifié dernier sur le catalogue OpenRouter), forte
// en agentic/code. Reasoning natif via reasoning.effort. Override via env.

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

// Pas de clé directe MiniMax configurée pour l'instant → OpenRouter only.
// Si Bibi ajoute MINIMAX_API_KEY, resolveRoute basculera en direct.
const DIRECT_KEY = process.env.MINIMAX_API_KEY || "";
const DIRECT_BASE = "https://api.minimax.io/v1";
const DIRECT_MODEL = "MiniMax-M2.7";
const OR_MODEL = process.env.MINIMAX_OPENROUTER_MODEL || "minimax/minimax-m3";

function getMockResponse(req: AskRequest, displayName: string): string {
  const sys = (req.system ?? "").toLowerCase();
  const q = req.prompt.trim().slice(0, 180);
  if (sys.includes("critique") || sys.includes("réagis")) {
    return `[${displayName} (Mock)] Réaction : sur « ${q} », je vérifierais les hypothèses implicites et les cas limites avant de valider.`;
  }
  if (sys.includes("synthèse") || sys.includes("juge")) {
    return `[${displayName} (Mock)] Synthèse : approche pragmatique par étapes, en sécurisant les invariants sur « ${q} ».`;
  }
  return `[${displayName} (Mock)] Réponse simulée de MiniMax. Demande : « ${q} ». (aucune clé API)`;
}

export class MiniMaxApiConnector implements Connector {
  readonly id = "minimax";
  readonly displayName = "MiniMax";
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
      providerLabel: "MiniMax",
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
      title: "boby council-chat / MiniMax",
    });
  }

  async healthCheck(): Promise<HealthStatus> {
    if (DIRECT_KEY) {
      return { ok: true, detail: `MiniMax API (clé directe, ${DIRECT_MODEL}) prêt.` };
    }
    if (openRouterKey()) {
      return { ok: true, detail: `MiniMax via OpenRouter (${OR_MODEL}) prêt.` };
    }
    return {
      ok: false,
      detail: "MiniMax: ni MINIMAX_API_KEY ni OPENROUTER_API_KEY (mock).",
    };
  }
}
