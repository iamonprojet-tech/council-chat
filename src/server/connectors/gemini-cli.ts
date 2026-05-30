// Gemini connector — MIGRÉ du CLI local vers OpenRouter le 2026-05-29.
//
// Raison (demande Bibi + CDC) : le binaire `gemini` headless crashait /
// timeoutait (crash sur formats longs, `--skip-trust`, prompts interactifs
// bloquants → abort 120s). Via OpenRouter : plus de binaire local, streaming
// réel, thinking natif (delta.reasoning normalisé par OpenRouter), timeout 90s
// dynamique + retry partagés. Le nom de classe/id reste `gemini` pour ne pas
// toucher le registry.
//
// Modèle par défaut : gemini-3.1-pro-preview (dernier PRO, vérifié dispo).
// Override via GEMINI_OPENROUTER_MODEL (ex: google/gemini-2.5-pro si besoin de
// stabilité maximale).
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

const OR_MODEL = process.env.GEMINI_OPENROUTER_MODEL || "google/gemini-3.1-pro-preview";

function getMockResponse(req: AskRequest, displayName: string): string {
  const sys = (req.system ?? "").toLowerCase();
  const q = req.prompt.trim().slice(0, 180);
  if (sys.includes("critique") || sys.includes("réagis")) {
    return `[${displayName} (Mock)] Gemini réagit : sur « ${q} », je vérifierais d'abord les hypothèses implicites avant de valider l'approche.`;
  }
  if (sys.includes("synthèse") || sys.includes("juge")) {
    return `[${displayName} (Mock)] Synthèse Gemini : la solution doit rester simple et testable. Question : « ${q} ».`;
  }
  return `[${displayName} (Mock)] Réponse simulée de Gemini. Demande : « ${q} ». (aucune clé API)`;
}

export class GeminiCliConnector implements Connector {
  readonly id = "gemini";
  readonly displayName = "Gemini";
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
      directKey: "", // pas de clé Gemini directe : OpenRouter uniquement (sinon mock)
      directBaseUrl: "",
      directModel: "",
      openRouterModel: OR_MODEL,
      providerLabel: "Gemini",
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
      title: "boby council-chat / Gemini",
    });
  }

  async healthCheck(): Promise<HealthStatus> {
    if (openRouterKey()) {
      return { ok: true, detail: `Gemini via OpenRouter (${OR_MODEL}) prêt.` };
    }
    return {
      ok: false,
      detail: "Gemini: OPENROUTER_API_KEY absente (mock).",
    };
  }
}
