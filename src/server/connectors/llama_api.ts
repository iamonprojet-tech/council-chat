import type {
  AskRequest,
  Connector,
  HealthStatus,
  ReplyChunk,
  ReplyHandle,
} from "./types.ts";
import { toRoleMessages } from "./prompt.ts";
import { streamOpenRouter } from "./openrouter_client.ts";

const OPENROUTER_KEY = process.env.OPENROUTER_API_KEY || "";

// Default = Llama-4 Maverick (multimodal 1M ctx, $0.15/$0.60).
// Override env LLAMA_MODEL pour meta-llama/llama-4-scout (10M ctx).
const OR_MODEL = process.env.LLAMA_MODEL || "meta-llama/llama-4-maverick";

function getDirectKey(): { key: string; provider: "together" | "groq" | null } {
  if (process.env.TOGETHER_API_KEY) {
    return { key: process.env.TOGETHER_API_KEY, provider: "together" };
  }
  if (process.env.GROQ_API_KEY) {
    return { key: process.env.GROQ_API_KEY, provider: "groq" };
  }
  return { key: "", provider: null };
}

function getApiUrl(provider: "together" | "groq" | null): string {
  if (provider === "together") return "https://api.together.xyz/v1/chat/completions";
  if (provider === "groq") return "https://api.groq.com/openai/v1/chat/completions";
  return "";
}

function getModelName(provider: "together" | "groq" | null): string {
  if (provider === "together") return "meta-llama/Llama-4-Scout-17B-16E-Instruct";
  if (provider === "groq") return "llama-3.3-70b-versatile";
  return "";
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
  return `[${displayName} (Mock)] Réponse simulée de Llama. Demande : « ${q} ». (OPENROUTER_API_KEY/TOGETHER_API_KEY/GROQ_API_KEY manquantes)`;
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

    const { key, provider } = getDirectKey();
    if (!key || !provider) {
      const mockText = getMockResponse(req, this.displayName);
      for (const token of mockText.split(/(\s+)/)) {
        if (signal?.aborted) return;
        yield { delta: token };
        await new Promise((r) => setTimeout(r, 20));
      }
      return;
    }

    const apiUrl = getApiUrl(provider);
    const modelName = getModelName(provider);
    const timeout = AbortSignal.timeout(30_000);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

    const res = await fetch(apiUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "authorization": `Bearer ${key}`,
      },
      body: JSON.stringify({
        model: modelName,
        messages,
        stream: true,
      }),
      signal: combined,
    });

    if (!res.ok || !res.body) {
      const errText = await res.text().catch(() => "");
      throw new Error(`Llama API (${provider}) a répondu ${res.status}: ${errText.slice(0, 300)}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          const cleanLine = line.trim();
          if (!cleanLine) continue;
          if (cleanLine === "data: [DONE]") break;
          if (cleanLine.startsWith("data: ")) {
            const dataStr = cleanLine.slice(6);
            try {
              const data = JSON.parse(dataStr);
              const delta = data.choices?.[0]?.delta?.content ?? "";
              if (delta) {
                yield { delta };
              }
            } catch {
              // Ignore incomplete JSON chunks
            }
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  async healthCheck(): Promise<HealthStatus> {
    if (OPENROUTER_KEY) {
      return {
        ok: true,
        detail: `Llama live via OpenRouter (model=${OR_MODEL}).`,
      };
    }
    const { key, provider } = getDirectKey();
    if (!key || !provider) {
      return {
        ok: false,
        detail: "Llama : ni OPENROUTER_API_KEY ni TOGETHER_API_KEY ni GROQ_API_KEY (mode simulation actif).",
      };
    }
    return {
      ok: true,
      detail: `Llama live via ${provider === "together" ? "Together AI" : "Groq"}.`,
    };
  }
}
