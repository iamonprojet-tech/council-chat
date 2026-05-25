// Brief 1 v0.90.0 — Perplexity adapter (recherche profonde).
//
// Deux modes:
//   - mode="quick" (défaut) → modèle online léger pour Q&A factuel + sources
//   - mode="deep"           → modèle deep-research pour synthèse multi-sources
//
// Modèles Perplexity au 2026-05-25 (cf perplexity.ai/settings/models):
//   - "sonar"                → online léger (anciennement sonar-medium-online)
//   - "sonar-pro"            → online plus puissant
//   - "sonar-deep-research"  → recherche profonde, multi-tours, plus cher
// Note: l'API Perplexity expose `/chat/completions` style OpenAI.
// Si le nom de modèle a changé, surcharger via env PERPLEXITY_MODEL_QUICK /
// PERPLEXITY_MODEL_DEEP.
//
// PERPLEXITY_API_KEY doit être présente dans .env. Sans clé: connect()
// retourne {ok:false} et toutes les calls retournent l'error.

import type { ToolAdapter, ToolSpec, ToolCallResult } from "../types.ts";

const API_URL = "https://api.perplexity.ai/chat/completions";
const TIMEOUT_MS_QUICK = 30_000;
const TIMEOUT_MS_DEEP = 120_000;

const MODEL_QUICK = process.env.PERPLEXITY_MODEL_QUICK ?? "sonar";
const MODEL_DEEP = process.env.PERPLEXITY_MODEL_DEEP ?? "sonar-deep-research";

interface PerplexitySearchArgs {
  query?: unknown;
  mode?: unknown;
  recency?: unknown;
  max_tokens?: unknown;
}

interface ChatChoice {
  message?: { content?: string; role?: string };
  finish_reason?: string;
}

interface ChatResponse {
  id?: string;
  model?: string;
  choices?: ChatChoice[];
  citations?: string[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
}

export class PerplexityAdapter implements ToolAdapter {
  readonly id = "perplexity" as const;
  private apiKey: string | null = null;
  private connected = false;

  async connect(_config: Record<string, unknown> = {}): Promise<{ ok: boolean; error?: string }> {
    const key = process.env.PERPLEXITY_API_KEY;
    if (!key) {
      this.connected = false;
      return {
        ok: false,
        error: "PERPLEXITY_API_KEY missing in environment (cf docs/runbooks/secrets-setup.md)",
      };
    }
    this.apiKey = key;
    this.connected = true;
    return { ok: true };
  }

  isConnected(): boolean {
    return this.connected;
  }

  listTools(): ToolSpec[] {
    return [
      {
        name: "perplexity.search",
        description:
          "Recherche web sourcée via Perplexity. mode=quick (sonar online) ou deep (sonar-deep-research).",
        requiredScopes: ["web:search"],
      },
    ];
  }

  async call(tool: string, args: Record<string, unknown>): Promise<ToolCallResult> {
    if (tool !== "perplexity.search") {
      return { ok: false, error: `unknown tool "${tool}" for perplexity adapter` };
    }
    if (!this.connected || !this.apiKey) {
      return { ok: false, error: "perplexity adapter not connected (PERPLEXITY_API_KEY missing)" };
    }
    const a = args as PerplexitySearchArgs;
    if (typeof a.query !== "string" || a.query.length === 0) {
      return { ok: false, error: "query (string) required" };
    }
    const mode = a.mode === "deep" ? "deep" : "quick";
    const model = mode === "deep" ? MODEL_DEEP : MODEL_QUICK;
    const timeoutMs = mode === "deep" ? TIMEOUT_MS_DEEP : TIMEOUT_MS_QUICK;

    // Recency filter (optionnel) : day/week/month/year ou undefined.
    const recency = typeof a.recency === "string" && ["day", "week", "month", "year"].includes(a.recency)
      ? a.recency
      : undefined;

    const max_tokens = typeof a.max_tokens === "number"
      ? Math.min(4096, Math.max(64, Math.floor(a.max_tokens)))
      : 1024;

    const body: Record<string, unknown> = {
      model,
      messages: [
        {
          role: "system",
          content:
            "Tu es un assistant de recherche web. Réponds factuel + cite tes sources. Pas de flatterie.",
        },
        { role: "user", content: a.query },
      ],
      max_tokens,
      stream: false,
      return_citations: true,
    };
    if (recency) body.search_recency_filter = recency;

    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(API_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      clearTimeout(t);
      if (!res.ok) {
        const txt = await res.text().catch(() => "");
        return {
          ok: false,
          error: `perplexity HTTP ${res.status} (model=${model}): ${txt.slice(0, 300)}`,
        };
      }
      const data = (await res.json()) as ChatResponse;
      const answer = data.choices?.[0]?.message?.content ?? "";
      const citations = Array.isArray(data.citations) ? data.citations : [];
      return {
        ok: true,
        data: {
          answer,
          citations,
          model: data.model ?? model,
          usage: data.usage,
          mode,
        },
      };
    } catch (err) {
      clearTimeout(t);
      return { ok: false, error: `perplexity fetch failed: ${(err as Error).message}` };
    }
  }
}
