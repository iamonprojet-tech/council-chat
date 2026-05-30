// Mistral connector — route auto :
//   1. MISTRAL_API_KEY (clé directe La Plateforme) → SDK @mistralai/mistralai
//   2. OPENROUTER_API_KEY                           → mistralai/codestral-2508
//   3. aucune                                       → mock
//
// Mistral n'expose pas de raisonnement natif sur les modèles non-Magistral.
// Le champ thinking sera vide (graceful).

import type {
  AskRequest,
  Connector,
  HealthStatus,
  ReplyChunk,
  ReplyHandle,
} from "./types.ts";
import { toRoleMessages } from "./prompt.ts";
import { Mistral } from "@mistralai/mistralai";
import {
  openRouterKey,
  resolveRoute,
  streamOpenAICompatible,
} from "./openrouter_base.ts";

const DIRECT_KEY = process.env.MISTRAL_API_KEY || "";
const DIRECT_MODEL = "codestral-latest";
// Refresh 2026-05-29 : codestral = modèle code-complétion ; pour un membre de
// council généraliste, mistral-large-2512 (flagship) est plus pertinent. Vérifié
// dans le catalogue OpenRouter live.
const OR_MODEL = process.env.MISTRAL_OPENROUTER_MODEL || "mistralai/mistral-large-2512";

function getMockResponse(req: AskRequest, displayName: string): string {
  const sys = (req.system ?? "").toLowerCase();
  const q = req.prompt.trim().slice(0, 180);
  if (sys.includes("critique") || sys.includes("réagis")) {
    return `[${displayName} (Mock)] Mistral critique : Je propose d'isoler les composants et d'optimiser le typage. L'implémentation sur « ${q} » doit être modulaire.`;
  }
  if (sys.includes("synthèse") || sys.includes("juge")) {
    return `[${displayName} (Mock)] Synthèse Mistral : Un code propre et des tests unitaires solides résoudront les ambiguïtés sur « ${q} ».`;
  }
  return `[${displayName} (Mock)] Réponse simulée de Mistral. Demande : « ${q} ». (aucune clé API)`;
}

export class MistralApiConnector implements Connector {
  readonly id = "mistral_api";
  readonly displayName = "Mistral";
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

    // Clé directe Mistral → SDK natif (préserve l'API connue + retries).
    // PR-V099 + audit Codex P1.3 : le timeout doit être branché AU SDK,
    // sinon `client.chat.stream()` peut bloquer indéfiniment et le check
    // dans le `for await` n'aide à rien (await jamais résolu).
    // Le SDK Mistral accepte un 2e paramètre RequestOptions avec timeoutMs.
    if (DIRECT_KEY) {
      const MISTRAL_TIMEOUT_MS = 60_000;
      const timeoutSignal = AbortSignal.timeout(MISTRAL_TIMEOUT_MS);
      const combined = signal
        ? AbortSignal.any([signal, timeoutSignal])
        : timeoutSignal;
      try {
        const client = new Mistral({ apiKey: DIRECT_KEY });
        // Branche signal + timeoutMs au SDK pour vrai abort en cas de stall.
        const stream = await client.chat.stream(
          {
            model: DIRECT_MODEL,
            messages: messages.map((m) => ({ role: m.role, content: m.content })),
          },
          {
            fetchOptions: { signal: combined },
            timeoutMs: MISTRAL_TIMEOUT_MS,
          } as unknown as Parameters<typeof client.chat.stream>[1],
        );
        for await (const chunk of stream) {
          if (combined.aborted) {
            throw new Error(
              signal?.aborted
                ? "Mistral stream aborted by user"
                : "Mistral stream timeout (60s)",
            );
          }
          const rawContent = chunk.data.choices?.[0]?.delta?.content ?? "";
          const delta = typeof rawContent === "string" ? rawContent : "";
          if (delta) yield { delta };
        }
      } catch (err) {
        throw new Error(`Mistral API error: ${(err as Error).message}`);
      }
      return;
    }

    // Fallback OpenRouter via client OpenAI-compat partagé.
    if (openRouterKey()) {
      yield* streamOpenAICompatible({
        baseUrl: "https://openrouter.ai/api/v1",
        apiKey: openRouterKey(),
        model: OR_MODEL,
        messages,
        signal,
        // Codestral/Mistral n'a pas de reasoning : on désactive pour économiser tokens.
        includeReasoning: false,
        title: "boby council-chat / Mistral",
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
    if (DIRECT_KEY) {
      return { ok: true, detail: "Mistral API (clé directe) prête." };
    }
    if (openRouterKey()) {
      return { ok: true, detail: `Mistral via OpenRouter (${OR_MODEL}) prêt.` };
    }
    return {
      ok: false,
      detail: "Mistral: ni MISTRAL_API_KEY ni OPENROUTER_API_KEY (mock).",
    };
  }
}

// Suppress legacy unused import warning if SDK has no shim
void resolveRoute;
