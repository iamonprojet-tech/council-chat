// GLM (Zhipu AI) — 11ᵉ IA du council, OpenRouter-only.
// Modèle par défaut : z-ai/glm-5.1 (sortie 7 avril 2026, 202K ctx, $0.98/$3.08).
// Bench : #1 open-source SWE-Bench Pro (58.4), ~94.6% Claude Opus 4.6.
// Reasoning natif configurable (effort low|medium|high).

import type {
  AskRequest,
  Connector,
  HealthStatus,
  ReplyChunk,
  ReplyHandle,
} from "./types.ts";
import { toRoleMessages } from "./prompt.ts";
import { streamOpenRouter, type ReasoningEffort } from "./openrouter_client.ts";

const OPENROUTER_KEY = process.env.OPENROUTER_API_KEY || "";
const OR_MODEL = process.env.GLM_MODEL || "z-ai/glm-5.1";

function reasoningEffort(): ReasoningEffort | null {
  const raw = (process.env.GLM_REASONING || "medium").toLowerCase();
  if (raw === "off" || raw === "none" || raw === "false") return null;
  if (raw === "low" || raw === "medium" || raw === "high") return raw;
  return "medium";
}

function getMockResponse(req: AskRequest, displayName: string): string {
  const sys = (req.system ?? "").toLowerCase();
  const q = req.prompt.trim().slice(0, 180);
  if (sys.includes("critique") || sys.includes("réagis")) {
    return `[${displayName} (Mock)] GLM critique : Le raisonnement bénéficierait d'une décomposition explicite des étapes pour « ${q} ».`;
  }
  if (sys.includes("synthèse") || sys.includes("juge")) {
    return `[${displayName} (Mock)] Synthèse GLM : La meilleure approche combine open-source robuste et benchmarks reproductibles sur « ${q} ».`;
  }
  return `[${displayName} (Mock)] Réponse simulée de GLM. Demande : « ${q} ». (OPENROUTER_API_KEY manquante)`;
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

    if (OPENROUTER_KEY) {
      yield* streamOpenRouter({
        model: OR_MODEL,
        messages,
        apiKey: OPENROUTER_KEY,
        signal,
        reasoning: reasoningEffort(),
      });
      return;
    }

    const mockText = getMockResponse(req, this.displayName);
    for (const token of mockText.split(/(\s+)/)) {
      if (signal?.aborted) return;
      yield { delta: token };
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  async healthCheck(): Promise<HealthStatus> {
    if (OPENROUTER_KEY) {
      return {
        ok: true,
        detail: `GLM live via OpenRouter (model=${OR_MODEL}, reasoning=${reasoningEffort() ?? "off"}).`,
      };
    }
    return {
      ok: false,
      detail: "GLM : OPENROUTER_API_KEY non configurée (mode simulation actif).",
    };
  }
}
