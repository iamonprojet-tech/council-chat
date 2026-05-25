import type {
  AskRequest,
  Connector,
  HealthStatus,
  ReplyChunk,
  ReplyHandle,
} from "./types.ts";
import { toRoleMessages } from "./prompt.ts";
import { Mistral } from "@mistralai/mistralai";
import { streamOpenRouter } from "./openrouter_client.ts";

const OPENROUTER_KEY = process.env.OPENROUTER_API_KEY || "";
const DIRECT_KEY = process.env.MISTRAL_API_KEY || "";
const DIRECT_MODEL = "codestral-latest";

// Mistral Medium 3.1 — frontier multimodal (avril 2026) via OpenRouter.
const OR_MODEL = process.env.MISTRAL_MODEL || "mistralai/mistral-medium-3.1";

function getMockResponse(req: AskRequest, displayName: string): string {
  const sys = (req.system ?? "").toLowerCase();
  const q = req.prompt.trim().slice(0, 180);
  if (sys.includes("critique") || sys.includes("réagis")) {
    return `[${displayName} (Mock)] Mistral critique : Je propose d'isoler les composants et d'optimiser le typage. L'implémentation sur « ${q} » doit être modulaire.`;
  }
  if (sys.includes("synthèse") || sys.includes("juge")) {
    return `[${displayName} (Mock)] Synthèse Mistral : Un code propre et des tests unitaires solides résoudront les ambiguïtés sur « ${q} ».`;
  }
  return `[${displayName} (Mock)] Réponse simulée de Mistral. Demande : « ${q} ». (MISTRAL_API_KEY/OPENROUTER_API_KEY manquantes)`;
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
        reasoning: null,
      });
      return;
    }

    if (!DIRECT_KEY) {
      const mockText = getMockResponse(req, this.displayName);
      for (const token of mockText.split(/(\s+)/)) {
        if (signal?.aborted) return;
        yield { delta: token };
        await new Promise((r) => setTimeout(r, 20));
      }
      return;
    }

    try {
      const client = new Mistral({ apiKey: DIRECT_KEY });
      const stream = await client.chat.stream({
        model: DIRECT_MODEL,
        messages: messages.map((m) => ({
          role: m.role,
          content: m.content,
        })),
      });

      for await (const chunk of stream) {
        if (signal?.aborted) break;
        const rawContent = chunk.data.choices?.[0]?.delta?.content ?? "";
        const delta = typeof rawContent === "string" ? rawContent : "";
        if (delta) {
          yield { delta };
        }
      }
    } catch (err) {
      throw new Error(`Mistral API error: ${(err as Error).message}`);
    }
  }

  async healthCheck(): Promise<HealthStatus> {
    if (OPENROUTER_KEY) {
      return {
        ok: true,
        detail: `Mistral live via OpenRouter (model=${OR_MODEL}).`,
      };
    }
    if (!DIRECT_KEY) {
      return {
        ok: false,
        detail: "Mistral : ni OPENROUTER_API_KEY ni MISTRAL_API_KEY (mode simulation actif).",
      };
    }
    return {
      ok: true,
      detail: "Mistral live via API directe (MISTRAL_API_KEY).",
    };
  }
}
