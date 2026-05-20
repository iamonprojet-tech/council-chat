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
import { getSecret, getSecretFromService } from "../keychain.ts";

/**
 * Résolution de la clé Perplexity, dans cet ordre :
 *   1. process.env.PERPLEXITY_API_KEY (override explicite)
 *   2. Keychain service="perplexity-api" account=$USER (convention
 *      `security add-generic-password -s perplexity-api`)
 *   3. Keychain service="council-chat" account="perplexity-api-key"
 *      (convention interne boby pour les secrets tiers)
 * Retourne undefined si rien trouvé.
 */
function resolvePerplexityKey(): string | undefined {
  const fromEnv = process.env.PERPLEXITY_API_KEY;
  if (fromEnv && fromEnv.trim().length > 0) return fromEnv;
  const user = process.env.USER || process.env.LOGNAME;
  if (user) {
    const fromUser = getSecretFromService(user, "perplexity-api");
    if (fromUser) return fromUser;
  }
  const fromBoby = getSecret("perplexity-api-key");
  if (fromBoby) return fromBoby;
  return undefined;
}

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
    return resolvePerplexityKey();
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
    // Cap dur sur la longueur de query (cohérent avec parametersSchema
    // maxLength: 2000). Suite à audit Codex : sans cap runtime, un
    // appelant qui contourne le schéma peut envoyer une query énorme.
    if (query.length > 2000) {
      return {
        ok: false,
        content: null,
        error: `query trop longue (${query.length} > 2000)`,
        latencyMs: 0,
      };
    }
    // Fix Gemini : si le modèle demandé n'est pas dans PRICING, on REFUSE
    // (au lieu du fallback silencieux). Évite qu'une IA force sonar-pro
    // (15× plus cher) à l'insu de Bibi.
    let model: string;
    if (typeof params.model === "string") {
      if (!PRICING[params.model]) {
        return {
          ok: false,
          content: null,
          error: `modèle inconnu : ${params.model} (disponibles : ${Object.keys(PRICING).join(", ")})`,
          latencyMs: 0,
        };
      }
      model = params.model;
    } else {
      model = DEFAULT_MODEL;
    }
    // Fix Codex round 2 : Number.isFinite + Number.isInteger pour éviter
    // NaN / float qui devient null en JSON ou cause comportement étrange
    // côté Perplexity.
    let maxTokens = 800;
    if (typeof params.maxTokens === "number" &&
        Number.isFinite(params.maxTokens) &&
        Number.isInteger(params.maxTokens)) {
      maxTokens = Math.max(100, Math.min(4000, params.maxTokens));
    }

    // Fix Gemini + Codex : calcul du coût MAX possible avant l'appel.
    // Si le budget de la requête est plafonné via maxUsdPerDay côté policy,
    // on évite de dépenser au-delà. Le worst-case = prompt + completion =
    // maxTokens pour les deux (approximation conservative).
    const maxCostUsd = estimateCost(model, {
      prompt_tokens: Math.ceil(query.length / 4), // ~4 chars per token
      completion_tokens: maxTokens,
    });

    const t0 = Date.now();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30_000);
    try {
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
      if (!r.ok) {
        return {
          ok: false,
          content: null,
          error: `Perplexity HTTP ${r.status}`,
          latencyMs: Date.now() - t0,
          estimatedCostUsd: maxCostUsd,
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
        estimatedCostUsd: maxCostUsd, // worst-case déclaré même en erreur
      };
    } finally {
      // Fix Codex : clearTimeout dans tous les chemins (incluant catch),
      // évite les timers pendants après abort/erreur réseau.
      clearTimeout(timeout);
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

/**
 * Coût MAX possible d'un appel Perplexity en USD, basé sur :
 * - prompt_tokens estimés via longueur query / 4 (heuristique conservative)
 * - completion_tokens = maxTokens (worst case)
 *
 * À utiliser AVANT l'appel pour enforcer maxUsdPerDay via le security
 * layer. Suite à audit Codex 2026-05-21 (round 2).
 */
export function estimateMaxPerplexityCost(
  model: string,
  queryLength: number,
  maxTokens: number,
): number {
  return estimateCost(model, {
    prompt_tokens: Math.ceil(queryLength / 4),
    completion_tokens: maxTokens,
  });
}

/** Liste les modèles supportés (pour validation côté connector). */
export function listPerplexityModels(): string[] {
  return Object.keys(PRICING);
}

export const PERPLEXITY_DEFAULT_MODEL = DEFAULT_MODEL;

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
