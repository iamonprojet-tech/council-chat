// DeepSeek connector — route auto :
//   1. DEEPSEEK_API_KEY (clé directe DeepSeek)        → api.deepseek.com
//   2. OPENROUTER_API_KEY                              → deepseek/deepseek-v4-pro-0813
//   3. aucune                                          → mock
//
// Thinking : DeepSeek expose `reasoning_content` natif, capturé via
// le client OpenAI-compat partagé.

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

const directKey = (): string => process.env.DEEPSEEK_API_KEY || storedApiKey("deepseek_api");
const DIRECT_BASE = "https://api.deepseek.com/v1";
export const DEFAULT_DEEPSEEK_DIRECT_MODEL = "deepseek-v4-pro";
const DIRECT_MODEL = DEFAULT_DEEPSEEK_DIRECT_MODEL;
// Refresh 2026-09-08 : V4 Pro 0813 est le dernier flagship DeepSeek disponible.
// Override OpenRouter via env.
export const DEFAULT_DEEPSEEK_OPENROUTER_MODEL = "deepseek/deepseek-v4-pro-0813";
const OR_MODEL = process.env.DEEPSEEK_OPENROUTER_MODEL || DEFAULT_DEEPSEEK_OPENROUTER_MODEL;

function getMockResponse(req: AskRequest, displayName: string): string {
  const sys = (req.system ?? "").toLowerCase();
  const q = req.prompt.trim().slice(0, 180);
  if (sys.includes("critique") || sys.includes("réagis")) {
    return `[${displayName} (Mock)] En réaction aux autres réponses, je pense qu'il est capital de sécuriser le code et d'éviter les régressions sur « ${q} ».`;
  }
  if (sys.includes("synthèse") || sys.includes("juge")) {
    return `[${displayName} (Mock)] Synthèse : Nous devrions valider le fonctionnement global de cette fonctionnalité avant le déploiement sur « ${q} ».`;
  }
  return `[${displayName} (Mock)] Réponse simulée de DeepSeek. Demande : « ${q} ». (aucune clé API)`;
}

export class DeepSeekApiConnector implements Connector {
  readonly id = "deepseek_api";
  readonly displayName = "DeepSeek";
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
      providerLabel: "DeepSeek",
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
      title: "boby council-chat / DeepSeek",
    });
  }

  async healthCheck(): Promise<HealthStatus> {
    if (directKey()) {
      return { ok: true, detail: "DeepSeek API (clé directe) prête." };
    }
    if (openRouterKey()) {
      return { ok: true, detail: `DeepSeek via OpenRouter (${OR_MODEL}) prêt.` };
    }
    return {
      ok: false,
      detail: "DeepSeek: ni DEEPSEEK_API_KEY ni OPENROUTER_API_KEY (mock).",
      reason: "DeepSeek n'est pas connecté : aucune clé API. Collez-en une dans Réglages, « Ajouter une IA » (ou définissez DEEPSEEK_API_KEY côté serveur), puis cliquez sur « Tester ».",
    };
  }
}
