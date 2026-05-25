import type {
  AskRequest,
  Connector,
  HealthStatus,
  ReplyChunk,
  ReplyHandle,
} from "./types.ts";
import { toRoleMessages } from "./prompt.ts";
import { BobyLocalAdapter } from "../mcp/gateway/adapters/boby_local.ts";
import { splitThinkTags } from "./openrouter_base.ts";

function getMockResponse(req: AskRequest, displayName: string): string {
  const sys = (req.system ?? "").toLowerCase();
  const q = req.prompt.trim().slice(0, 180);
  if (sys.includes("critique") || sys.includes("réagis")) {
    return `[${displayName} (Mock)] boby-local réagit : Les contraintes de la sandbox doivent être strictement respectées lors de la modification de « ${q} ».`;
  }
  if (sys.includes("synthèse") || sys.includes("juge")) {
    return `[${displayName} (Mock)] Synthèse boby-local : Je préconise d'écrire des scripts isolés pour valider le comportement de « ${q} ».`;
  }
  return `[${displayName} (Mock)] Réponse simulée de boby-local. Demande : « ${q} ». (BOBY_LOCAL_VLLM_URL manquante)`;
}

export class BobyLocalConnector implements Connector {
  readonly id = "boby-local";
  readonly displayName = "boby-local";
  readonly tier = 1 as const;
  readonly kind = "http";

  private readonly adapter = new BobyLocalAdapter();

  requiresManualLogin(): boolean {
    return false;
  }
  supportsGroupDebate(): boolean {
    return true;
  }
  supportsStreaming(): boolean {
    return false; // Adapter runs with stream: false
  }

  async sendMessage(req: AskRequest): Promise<ReplyHandle> {
    if (!this.adapter.isConnected()) {
      await this.adapter.connect().catch(() => {});
    }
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

    const vllmUrl = process.env.BOBY_LOCAL_VLLM_URL || "";
    if (!vllmUrl) {
      // Mock mode
      const mockText = getMockResponse(req, this.displayName);
      for (const token of mockText.split(/(\s+)/)) {
        if (signal?.aborted) return;
        yield { delta: token };
        await new Promise((r) => setTimeout(r, 20));
      }
      return;
    }

    if (!this.adapter.isConnected()) {
      const conn = await this.adapter.connect();
      if (!conn.ok) {
        throw new Error(`boby-local adapter connection failed: ${conn.error}`);
      }
    }

    const res = await this.adapter.call("boby_local.chat", { messages });
    if (!res.ok) {
      throw new Error(`boby-local échec : ${res.error}`);
    }

    const data = res.data as any;
    const content = data?.choices?.[0]?.message?.content ?? "";
    // PR-WIRE-5IA — Le serveur vLLM peut émettre <think>…</think> dans le
    // contenu (Qwen3-style). On les extrait pour alimenter le canal thinking.
    const reasoningField = data?.choices?.[0]?.message?.reasoning_content ?? "";
    const parsed = splitThinkTags(content, false);
    const thinkingOut = ((reasoningField || "") + (parsed.thinking || "")).trim();
    yield {
      delta: parsed.visible,
      thinking: thinkingOut || undefined,
    };
  }

  async healthCheck(): Promise<HealthStatus> {
    const vllmUrl = process.env.BOBY_LOCAL_VLLM_URL || "";
    if (!vllmUrl) {
      return {
        ok: false,
        detail: "boby-local: BOBY_LOCAL_VLLM_URL non configuré (mode simulation actif).",
      };
    }
    if (!this.adapter.isConnected()) {
      const res = await this.adapter.connect();
      if (!res.ok) {
        return {
          ok: false,
          detail: `boby-local connection failed: ${res.error}`,
        };
      }
    }
    // PR-HEALTH-MONITOR v0.89.3 — fetch live /v1/models pour vraiment
    // détecter un tunnel SSH down (anti-incident 25 mai). Timeout 5s,
    // best-effort : un fail réseau marque down sans crasher.
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 5_000);
    try {
      const res = await fetch(`${vllmUrl.replace(/\/$/, "")}/v1/models`, {
        method: "GET",
        signal: ac.signal,
      });
      if (!res.ok) {
        return { ok: false, detail: `boby-local /v1/models HTTP ${res.status}` };
      }
      return { ok: true, detail: `boby-local up (${vllmUrl})` };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { ok: false, detail: `boby-local fetch failed: ${msg.slice(0, 120)}` };
    } finally {
      clearTimeout(t);
    }
  }
}
