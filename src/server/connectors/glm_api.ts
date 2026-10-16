// GLM connector — route OpenRouter uniquement (pas de clé Z.ai directe pour l'instant).
//
// Promis dans v0.84.1, livré dans v0.89.2 (PR-CLEANUP).
// Modèle: z-ai/glm-5.3.
// Reasoning supporté via reasoning.effort (capté par streamOpenAICompatible).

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
import { storedApiKey } from "./stored_keys.ts";

const directKey = (): string => process.env.GLM_API_KEY || process.env.ZAI_API_KEY || storedApiKey("glm_api");
const DIRECT_BASE = "https://api.z.ai/api/paas/v4";
export const DEFAULT_GLM_DIRECT_MODEL = "glm-5.1";
const DIRECT_MODEL = DEFAULT_GLM_DIRECT_MODEL;
// Refresh 2026-09-08 : GLM-5.3 est disponible via OpenRouter ; l'API Z.ai
// directe documente GLM-5.1. Override OpenRouter via env.
export const DEFAULT_GLM_OPENROUTER_MODEL = "z-ai/glm-5.3";
const OR_MODEL = process.env.GLM_OPENROUTER_MODEL || DEFAULT_GLM_OPENROUTER_MODEL;

function getMockResponse(req: AskRequest, displayName: string): string {
  const sys = (req.system ?? "").toLowerCase();
  const q = req.prompt.trim().slice(0, 180);
  if (sys.includes("critique") || sys.includes("réagis")) {
    return `[${displayName} (Mock)] Réaction : sur « ${q} », attention aux régressions silencieuses et aux contrats implicites.`;
  }
  if (sys.includes("synthèse") || sys.includes("juge")) {
    return `[${displayName} (Mock)] Synthèse : les approches convergent, on peut avancer par étapes mesurées sur « ${q} ».`;
  }
  return `[${displayName} (Mock)] Réponse simulée de GLM. Demande : « ${q} ». (aucune clé API)`;
}

export class GlmApiConnector implements Connector {
  readonly id = "glm_api";
  readonly displayName = "GLM";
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
      directKey: directKey(),
      directBaseUrl: DIRECT_BASE,
      directModel: DIRECT_MODEL,
      openRouterModel: OR_MODEL,
      providerLabel: "GLM",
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
      title: "boby council-chat / GLM",
    });
  }

  async healthCheck(): Promise<HealthStatus> {
    if (directKey()) {
      return { ok: true, detail: "GLM API (Z.ai clé directe) prêt." };
    }
    if (openRouterKey()) {
      return { ok: true, detail: `GLM via OpenRouter (${OR_MODEL}) prêt.` };
    }
    return {
      ok: false,
      detail: "GLM: ni GLM_API_KEY ni OPENROUTER_API_KEY (mock).",
      reason: "GLM n'est pas connecté : aucune clé API. Collez-en une dans Réglages, « Ajouter une IA » (ou définissez GLM_API_KEY côté serveur), puis cliquez sur « Tester ».",
    };
  }
}
