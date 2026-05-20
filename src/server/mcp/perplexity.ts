// MCP server "Perplexity Sonar" — Phase 2.2 S2.d.
//
// Couche 3 du stack web search : vision large, citations natives.
// Modèles : sonar (basique), sonar-pro (qualité), sonar-reasoning
// (chain-of-thought + sources).
//
// PAYANT — activé uniquement si PERPLEXITY_API_KEY présent.
// Budget plafonné via MCPProjectPolicy.maxUsdPerDay (security.ts).
//
// API doc : https://docs.perplexity.ai/api-reference/chat-completions

import type {
  MCPServer,
  MCPServerHealth,
  MCPToolCallResult,
  MCPToolDescriptor,
} from "./types.ts";

const ENDPOINT = "https://api.perplexity.ai/chat/completions";

// Pricing approximatif (mai 2026) — à actualiser si Perplexity change.
// USD per 1M tokens, prompt / completion.
// Source : https://docs.perplexity.ai/guides/pricing
const PRICING: Record<string, { in: number; out: number }> = {
  "sonar":            { in: 1.0,  out: 1.0 },
  "sonar-pro":        { in: 3.0,  out: 15.0 },
  "sonar-reasoning":  { in: 1.0,  out: 5.0 },
};

const DEFAULT_MODEL = "sonar";

interface PerplexityResponse {
  id?: string;
  model?: string;
  choices?: Array<{
    message?: {
      role?: string;
      content?: string;
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
  citations?: string[];
}

const askTool: MCPToolDescriptor = {
  name: "ask",
  description:
    "Pose une question à Perplexity Sonar avec recherche web et " +
    "citations natives. Plus coûteux que DuckDuckGo/Brave mais " +
    "synthèse + sources. Choix du modèle : 'sonar' (default), " +
    "'sonar-pro' (qualité), 'sonar-reasoning' (CoT).",
  category: "web-search",
  risk: "low",
  defaultDisabled: true,
  parametersSchema: {
    type: "object",
    additionalProperties: false,
    required: ["query"],
    properties: {
      query: {
        type: "string",
        minLength: 1,
        maxLength: 2000,
        description: "Question en langage naturel",
      },
      model: {
        type: "string",
        enum: ["sonar", "sonar-pro", "sonar-reasoning"],
        description: "Modèle Perplexity (défaut: sonar)",
      },
      maxTokens: {
        type: "integer",
        minimum: 100,
        maximum: 4000,
        description: "Limite tokens de réponse (défaut 800)",
      },
    },
  },
};

export class PerplexityMCPServer implements MCPServer {
  readonly id = "perplexity";
  readonly displayName = "Perplexity Sonar";
  readonly description = "Web search + LLM synthèse + citations (PAYANT)";

  private get apiKey(): string | undefined {
    return process.env.PERPLEXITY_API_KEY;
  }

  listTools(): MCPToolDescriptor[] {
    return [askTool];
  }

  async call(toolName: string, params: Record<string, unknown>): Promise<MCPToolCallResult> {
    if (toolName !== "ask") {
      return {
        ok: false, content: null, error: `outil inconnu : ${toolName}`, latencyMs: 0,
      };
    }
    const key = this.apiKey;
    if (!key) {
      return {
        ok: false,
        content: null,
        error: "PERPLEXITY_API_KEY absente — Perplexity désactivé",
        latencyMs: 0,
      };
    }
    const query = typeof params.query === "string" ? params.query : "";
    if (!query.trim()) {
      return { ok: false, content: null, error: "query vide", latencyMs: 0 };
    }
    const model = typeof params.model === "string" && PRICING[params.model]
      ? params.model
      : DEFAULT_MODEL;
    const maxTokens = typeof params.maxTokens === "number"
      ? Math.max(100, Math.min(4000, params.maxTokens))
      : 800;

    const t0 = Date.now();
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 30_000);
      const r = await fetch(ENDPOINT, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${key}`,
          "Content-Type": "application/json",
          "Accept": "application/json",
        },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: query }],
          max_tokens: maxTokens,
        }),
        signal: controller.signal,
      });
      clearTimeout(timeout);
      if (!r.ok) {
        return {
          ok: false,
          content: null,
          error: `Perplexity HTTP ${r.status}`,
          latencyMs: Date.now() - t0,
        };
      }
      const json = (await r.json()) as PerplexityResponse;
      const text = json.choices?.[0]?.message?.content ?? "";
      const citations = json.citations ?? [];
      const usage = json.usage ?? {};
      const cost = estimateCost(model, usage);

      return {
        ok: true,
        content: formatResponse(query, text, citations, model),
        latencyMs: Date.now() - t0,
        estimatedCostUsd: cost,
      };
    } catch (err) {
      return {
        ok: false,
        content: null,
        error: `fetch Perplexity échec : ${err instanceof Error ? err.message : String(err)}`,
        latencyMs: Date.now() - t0,
      };
    }
  }

  async healthCheck(): Promise<MCPServerHealth> {
    if (!this.apiKey) {
      return {
        ok: false,
        detail: "PERPLEXITY_API_KEY absente — récupère une clé sur " +
                "https://docs.perplexity.ai/getting-started/quickstart " +
                "(coût ~$1-15 / 1M tokens selon le modèle)",
        needsConfig: true,
        expectedEnv: "PERPLEXITY_API_KEY",
      };
    }
    return {
      ok: true,
      detail: "Perplexity configuré (budget journalier via MCPProjectPolicy)",
    };
  }
}

function estimateCost(
  model: string,
  usage: { prompt_tokens?: number; completion_tokens?: number },
): number {
  const p = PRICING[model] ?? PRICING[DEFAULT_MODEL];
  const inTokens = usage.prompt_tokens ?? 0;
  const outTokens = usage.completion_tokens ?? 0;
  return (inTokens * p.in + outTokens * p.out) / 1_000_000;
}

function formatResponse(
  query: string,
  text: string,
  citations: string[],
  model: string,
): string {
  const parts: string[] = [
    `Perplexity (${model}) — réponse à : « ${query} »`,
    "",
    text,
  ];
  if (citations.length > 0) {
    parts.push("", "**Sources :**");
    citations.forEach((c, i) => parts.push(`[${i + 1}] ${c}`));
  }
  return parts.join("\n");
}
