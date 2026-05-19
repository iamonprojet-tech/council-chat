// Tier 1 — connecteur Ollama (modèles locaux, HTTP localhost:11434).
// 100% local, hors-ligne, gratuit, sans CGU ni risque de ban.
// Vrai streaming token par token. Instanciable plusieurs fois pour
// exposer plusieurs modèles locaux comme participants distincts
// (ex. un généraliste + DeepSeek).
import type {
  AskRequest,
  Connector,
  HealthStatus,
  ReplyChunk,
  ReplyHandle,
} from "./types.ts";
import { toRoleMessages } from "./prompt.ts";

const HOST = process.env.OLLAMA_HOST || "http://localhost:11434";

export interface OllamaOptions {
  id?: string;
  model?: string;
  displayName?: string;
}

interface OllamaInternal {
  messages: ReturnType<typeof toRoleMessages>;
  signal?: AbortSignal;
}

export class OllamaConnector implements Connector {
  readonly id: string;
  readonly displayName: string;
  readonly tier = 1 as const;
  readonly kind = "http";
  private readonly model: string;

  constructor(opts: OllamaOptions = {}) {
    this.model = opts.model || process.env.OLLAMA_MODEL || "llama3.2";
    this.id = opts.id || "ollama";
    this.displayName = opts.displayName || `Ollama (${this.model})`;
  }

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
    const internal: OllamaInternal = {
      messages: toRoleMessages(req),
      signal: req.signal,
    };
    return { connectorId: this.id, internal };
  }

  async *fetchReply(handle: ReplyHandle): AsyncIterable<ReplyChunk> {
    const { messages, signal } = handle.internal as OllamaInternal;
    // Timeout de génération : sans ça un modèle local bloqué fige le tour.
    const timeout = AbortSignal.timeout(180_000);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const res = await fetch(`${HOST}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: this.model, messages, stream: true }),
      signal: combined,
    });
    if (!res.ok || !res.body) {
      throw new Error(
        `Ollama a répondu ${res.status}. Modèle « ${this.model} » installé et lancé ?`,
      );
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        try {
          const obj = JSON.parse(line) as {
            message?: { content?: string };
            done?: boolean;
          };
          if (obj.message?.content) yield { delta: obj.message.content };
          if (obj.done) return;
        } catch {
          // ligne partielle / non-JSON : ignorée
        }
      }
    }
  }

  async healthCheck(): Promise<HealthStatus> {
    try {
      const res = await fetch(`${HOST}/api/tags`, {
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) {
        return { ok: false, detail: `Ollama joignable mais réponse ${res.status}.` };
      }
      const data = (await res.json()) as { models?: { name: string }[] };
      const names = (data.models ?? []).map((m) => m.name);
      const hasModel = names.some(
        (n) => n === this.model || n.startsWith(`${this.model}:`),
      );
      if (!hasModel) {
        return {
          ok: false,
          detail: `Ollama OK mais modèle « ${this.model} » absent. Faire : ollama pull ${this.model}`,
        };
      }
      return { ok: true, detail: `Ollama OK — modèle « ${this.model} » prêt.` };
    } catch {
      return {
        ok: false,
        detail: `Ollama injoignable sur ${HOST}. Lancer : ollama serve`,
      };
    }
  }
}
