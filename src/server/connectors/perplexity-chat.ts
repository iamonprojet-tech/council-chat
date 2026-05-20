// Connecteur Perplexity (Tier 1, HTTP) — adapteur entre l'interface
// Connector du registry chat et le MCP server PerplexityMCPServer.
//
// Permet d'utiliser Perplexity dans :
//   - le harness d'évaluation (`EVAL_EXECUTORS=perplexity npm run eval`)
//   - le mode chat / débat (au même titre que Claude/Codex/Gemini)
//
// Sous le capot, chaque sendMessage déclenche un appel au MCP server
// avec sa security layer (sanitization, audit). Le contenu retourné
// par fetchReply est déjà sanitisé.

import { PerplexityMCPServer } from "../mcp/perplexity.ts";
import type {
  AskRequest,
  Connector,
  HealthStatus,
  ReplyChunk,
  ReplyHandle,
} from "./types.ts";

const DEFAULT_MODEL = process.env.PERPLEXITY_MODEL || "sonar";
const MAX_QUERY_LEN = 1800; // marge sous le cap 2000 du connecteur MCP

export class PerplexityChatConnector implements Connector {
  readonly id = "perplexity";
  readonly displayName = "Perplexity";
  readonly tier = 1 as const;
  readonly kind = "http";

  private readonly mcp = new PerplexityMCPServer();

  requiresManualLogin(): boolean { return false; }
  supportsGroupDebate(): boolean { return true; }
  supportsStreaming(): boolean { return false; }

  async sendMessage(req: AskRequest): Promise<ReplyHandle> {
    // Pour Perplexity (moteur de recherche web), la constitution boby
    // n'apporte rien et fait dépasser le cap query 2000. On envoie
    // UNIQUEMENT le dernier message + une condensation du contexte si
    // nécessaire pour rester sous 1800 chars.
    let query = req.prompt;
    if (query.length > MAX_QUERY_LEN) {
      query = query.slice(query.length - MAX_QUERY_LEN);
    } else if (req.history.length > 0 && query.length < 200) {
      // Si la requête est très courte, on ajoute le dernier message
      // utilisateur du contexte pour aider Perplexity à comprendre la
      // question (mais sans la constitution).
      const lastUser = [...req.history]
        .reverse()
        .find((t) => t.role === "user");
      if (lastUser) {
        const ctx = lastUser.content;
        const available = MAX_QUERY_LEN - query.length - 20;
        if (available > 0) {
          query = `${ctx.slice(0, available)}\n\n${query}`;
        }
      }
    }
    return {
      connectorId: this.id,
      internal: { prompt: query },
    };
  }

  async *fetchReply(handle: ReplyHandle): AsyncIterable<ReplyChunk> {
    const { prompt } = handle.internal as { prompt: string };
    const r = await this.mcp.call("ask", {
      query: prompt,
      model: DEFAULT_MODEL,
      maxTokens: 800,
    });
    if (!r.ok) {
      throw new Error(`Perplexity échec : ${r.error ?? "inconnu"}`);
    }
    const text = typeof r.content === "string" ? r.content : JSON.stringify(r.content);
    yield { delta: text };
  }

  async healthCheck(): Promise<HealthStatus> {
    const h = await this.mcp.healthCheck();
    return {
      ok: h.ok,
      detail: h.detail,
      needsLogin: h.needsConfig,
    };
  }
}
