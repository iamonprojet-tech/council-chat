// Connecteur Perplexity (Tier 1, HTTP) — adapteur entre l'interface
// Connector du registry chat et le MCP server PerplexityMCPServer.
//
// Permet d'utiliser Perplexity dans :
//   - le harness d'évaluation (`EVAL_EXECUTORS=perplexity npm run eval`)
//   - le mode chat / débat (au même titre que Claude/Codex/Gemini)
//
// IMPORTANT — suite audit Codex 2026-05-21 (PR #13 round 2) :
// les appels passent OBLIGATOIREMENT par invokeMCPTool() du security
// layer (PR #11), avec une policy système (CHAT_MCP_*). Sans cela,
// le connector contournait le pipeline budget / sanitize / audit.

import {
  PerplexityMCPServer,
  PERPLEXITY_DEFAULT_MODEL,
  estimateMaxPerplexityCost,
  listPerplexityModels,
} from "../mcp/perplexity.ts";
import { invokeMCPTool } from "../mcp/security.ts";
import { getChatSystemPolicy } from "../mcp/chat_policy.ts";
import type {
  AskRequest,
  Connector,
  HealthStatus,
  ReplyChunk,
  ReplyHandle,
} from "./types.ts";
import { FILES_BLOCK_HEADER } from "./types.ts";

function resolveDefaultModel(): string {
  const fromEnv = process.env.PERPLEXITY_MODEL;
  if (fromEnv && listPerplexityModels().includes(fromEnv)) return fromEnv;
  return PERPLEXITY_DEFAULT_MODEL;
}

const MAX_QUERY_LEN = 1800; // marge sous le cap 2000 du connecteur MCP
const DEFAULT_MAX_TOKENS = 800;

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
    // Plan v3 2.5 — une pièce jointe ne part jamais dans une requête de recherche web.
    const own = (t: string) => (req.noTools ? t.split(FILES_BLOCK_HEADER)[0]! : t);
    let query = own(req.prompt);
    if (query.length > MAX_QUERY_LEN) {
      query = query.slice(query.length - MAX_QUERY_LEN);
    } else if (req.history.length > 0 && query.length < 200) {
      const lastUser = [...req.history]
        .reverse()
        .find((t) => t.role === "user");
      if (lastUser) {
        const ctx = own(lastUser.content);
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
    const model = resolveDefaultModel();
    const maxTokens = DEFAULT_MAX_TOKENS;

    // Route par le security layer : check policy (budget, allowlist,
    // enabledTools pour defaultDisabled) + sanitize + audit.
    const policy = getChatSystemPolicy();
    const tools = this.mcp.listTools();
    const tool = tools.find((t) => t.name === "ask");
    if (!tool) {
      throw new Error("PerplexityMCPServer ne déclare pas l'outil 'ask'");
    }

    // Cost pré-appel pour que checkMCPCall enforce maxUsdPerDay AVANT
    // d'appeler l'API (et donc avant de dépenser réellement).
    const estimatedCostUsd = estimateMaxPerplexityCost(model, prompt.length, maxTokens);

    const r = await invokeMCPTool(this.mcp, {
      projectId: policy.projectId,
      serverId: this.mcp.id,
      toolName: "ask",
      callerAgent: "perplexity-chat-connector",
      policy,
      tool,
      estimatedCostUsd,
    }, { query: prompt, model, maxTokens });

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
