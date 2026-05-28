// Llama connector — route auto :
//   1. TOGETHER_API_KEY  → api.together.xyz (Together AI, Llama 4 Scout)
//   2. GROQ_API_KEY      → api.groq.com (Llama 3.3 70B versatile)
//   3. OPENROUTER_API_KEY → meta-llama/llama-4-maverick (par défaut sur OR)
//   4. aucune            → mock
//
// Llama (toute version Meta) n'expose pas de raisonnement natif : le champ
// thinking sera vide (graceful).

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
  streamOpenAICompatible,
} from "./openrouter_base.ts";

// PR-V099 — Hermes 3 (fine-tune Llama 3.1 405B anti-hallucination, tool use
// propre, source : NousResearch / OpenRouter rankings April 2026) remplace
// llama-4-maverick qui hallucine régulièrement des tool_id inexistants.
// Override via env LLAMA_OPENROUTER_MODEL si Bibi veut tester autre chose.
const OR_MODEL =
  process.env.LLAMA_OPENROUTER_MODEL ||
  "nousresearch/hermes-3-llama-3.1-405b";

interface DirectRoute {
  baseUrl: string;
  apiKey: string;
  model: string;
  label: string;
}

function resolveDirect(): DirectRoute | null {
  if (process.env.TOGETHER_API_KEY) {
    return {
      baseUrl: "https://api.together.xyz/v1",
      apiKey: process.env.TOGETHER_API_KEY,
      model: "meta-llama/Llama-4-Scout-17B-16E-Instruct",
      label: "Together AI",
    };
  }
  if (process.env.GROQ_API_KEY) {
    return {
      baseUrl: "https://api.groq.com/openai/v1",
      apiKey: process.env.GROQ_API_KEY,
      model: "llama-3.3-70b-versatile",
      label: "Groq",
    };
  }
  return null;
}

function getMockResponse(req: AskRequest, displayName: string): string {
  const sys = (req.system ?? "").toLowerCase();
  const q = req.prompt.trim().slice(0, 180);
  if (sys.includes("critique") || sys.includes("réagis")) {
    return `[${displayName} (Mock)] Llama critique : La proposition doit être simplifiée pour réduire les risques de sécurité sur « ${q} ».`;
  }
  if (sys.includes("synthèse") || sys.includes("juge")) {
    return `[${displayName} (Mock)] Synthèse Llama : Il est recommandé de privilégier des patterns ouverts et robustes pour traiter « ${q} ».`;
  }
  return `[${displayName} (Mock)] Réponse simulée de Llama. Demande : « ${q} ». (aucune clé API)`;
}

export class LlamaApiConnector implements Connector {
  readonly id = "llama_api";
  readonly displayName = "Llama";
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
        messages: toRoleMessages(req),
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

    const direct = resolveDirect();
    if (direct) {
      yield* streamOpenAICompatible({
        baseUrl: direct.baseUrl,
        apiKey: direct.apiKey,
        model: direct.model,
        messages,
        signal,
        includeReasoning: false,
        title: `boby council-chat / Llama (${direct.label})`,
      });
      return;
    }

    if (openRouterKey()) {
      yield* streamOpenAICompatible({
        baseUrl: "https://openrouter.ai/api/v1",
        apiKey: openRouterKey(),
        model: OR_MODEL,
        messages,
        signal,
        includeReasoning: false,
        title: "boby council-chat / Llama",
      });
      return;
    }

    // Mock graceful.
    const mockText = getMockResponse(req, this.displayName);
    for (const token of mockText.split(/(\s+)/)) {
      if (signal?.aborted) return;
      yield { delta: token };
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  async healthCheck(): Promise<HealthStatus> {
    const direct = resolveDirect();
    if (direct) {
      return { ok: true, detail: `Llama API (${direct.label}, ${direct.model}) prêt.` };
    }
    if (openRouterKey()) {
      return { ok: true, detail: `Llama via OpenRouter (${OR_MODEL}) prêt.` };
    }
    return {
      ok: false,
      detail: "Llama: ni TOGETHER_API_KEY ni GROQ_API_KEY ni OPENROUTER_API_KEY (mock).",
    };
  }
}
