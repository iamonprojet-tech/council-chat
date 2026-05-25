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
const DIRECT_KEY = process.env.DASHSCOPE_API_KEY || "";
const DIRECT_URL = "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions";
const DIRECT_MODEL = "qwen3.6-plus";

// Default = Qwen 3.5 Plus 20260420 ($0.30/$1.80, 1M ctx, multimodal).
// Override env QWEN_MODEL pour qwen/qwen3.7-max ($2.50/$7.50, flagship mai 2026).
const OR_MODEL = process.env.QWEN_MODEL || "qwen/qwen3.5-plus-20260420";

function reasoningEffort(): ReasoningEffort | null {
  const raw = (process.env.QWEN_REASONING || "medium").toLowerCase();
  if (raw === "off" || raw === "none" || raw === "false") return null;
  if (raw === "low" || raw === "medium" || raw === "high") return raw;
  return "medium";
}

function getMockResponse(req: AskRequest, displayName: string): string {
  const sys = (req.system ?? "").toLowerCase();
  const q = req.prompt.trim().slice(0, 180);
  if (sys.includes("critique") || sys.includes("réagis")) {
    return `[${displayName} (Mock)] Qwen réagit : L'implémentation doit respecter la rigueur algorithmique et minimiser la latence sur « ${q} ».`;
  }
  if (sys.includes("synthèse") || sys.includes("juge")) {
    return `[${displayName} (Mock)] Synthèse Qwen : Un consensus se dégage pour l'utilisation d'APIs standardisées et d'interfaces unifiées pour « ${q} ».`;
  }
  return `[${displayName} (Mock)] Réponse simulée de Qwen. Demande : « ${q} ». (DASHSCOPE_API_KEY/OPENROUTER_API_KEY manquantes)`;
}

export class QwenApiConnector implements Connector {
  readonly id = "qwen_api";
  readonly displayName = "Qwen";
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

    if (!DIRECT_KEY) {
      const mockText = getMockResponse(req, this.displayName);
      for (const token of mockText.split(/(\s+)/)) {
        if (signal?.aborted) return;
        yield { delta: token };
        await new Promise((r) => setTimeout(r, 20));
      }
      return;
    }

    const timeout = AbortSignal.timeout(30_000);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

    const res = await fetch(DIRECT_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "authorization": `Bearer ${DIRECT_KEY}`,
      },
      body: JSON.stringify({
        model: DIRECT_MODEL,
        messages,
        stream: true,
      }),
      signal: combined,
    });

    if (!res.ok || !res.body) {
      const errText = await res.text().catch(() => "");
      throw new Error(`Qwen API a répondu ${res.status}: ${errText.slice(0, 300)}`);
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
        detail: `Qwen live via OpenRouter (model=${OR_MODEL}, reasoning=${reasoningEffort() ?? "off"}).`,
      };
    }
    if (!DIRECT_KEY) {
      return {
        ok: false,
        detail: "Qwen : ni OPENROUTER_API_KEY ni DASHSCOPE_API_KEY (mode simulation actif).",
      };
    }
    return {
      ok: true,
      detail: "Qwen live via API directe (DASHSCOPE_API_KEY).",
    };
  }
}
