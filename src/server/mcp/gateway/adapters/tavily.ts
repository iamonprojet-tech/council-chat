// PR74 — Tavily adapter.
//
// Note d'archi : PR74 utilise la REST API Tavily directement (pas MCP),
// pour livrer une intégration fonctionnelle sans dépendre du protocol
// JSON-RPC MCP. Le contrat ToolAdapter est respecté pour qu'on puisse
// swap pour le vrai serveur MCP Tavily en PR75 sans toucher gateway.ts.
//
// TAVILY_API_KEY doit être présente dans .env. Si absente, connect() retourne
// {ok:false, error:"TAVILY_API_KEY missing"} et toutes les calls retournent
// l'error correspondante.

import type { ToolAdapter, ToolSpec, ToolCallResult } from "../types.ts";

const TAVILY_URL = "https://api.tavily.com/search";
const TAVILY_TIMEOUT_MS = 15_000;

interface TavilySearchArgs {
  query?: unknown;
  max_results?: unknown;
  search_depth?: unknown;
}

export class TavilyAdapter implements ToolAdapter {
  readonly id = "tavily" as const;
  private apiKey: string | null = null;
  private connected = false;

  async connect(_config: Record<string, unknown> = {}): Promise<{ ok: boolean; error?: string }> {
    const key = process.env.TAVILY_API_KEY;
    if (!key) {
      this.connected = false;
      return { ok: false, error: "TAVILY_API_KEY missing in environment" };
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
        name: "tavily.search",
        description: "Web search via Tavily, returns ranked sources + snippets",
        requiredScopes: ["web:read"],
      },
    ];
  }

  async call(tool: string, args: Record<string, unknown>): Promise<ToolCallResult> {
    if (tool !== "tavily.search") {
      return { ok: false, error: `unknown tool "${tool}" for tavily adapter` };
    }
    if (!this.connected || !this.apiKey) {
      return { ok: false, error: "tavily adapter not connected" };
    }
    const a = args as TavilySearchArgs;
    if (typeof a.query !== "string" || a.query.length === 0) {
      return { ok: false, error: "query (string) required" };
    }
    const body = {
      api_key: this.apiKey,
      query: a.query,
      max_results: typeof a.max_results === "number" ? Math.min(10, Math.max(1, a.max_results)) : 5,
      search_depth: a.search_depth === "advanced" ? "advanced" : "basic",
    };
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), TAVILY_TIMEOUT_MS);
    try {
      const res = await fetch(TAVILY_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      clearTimeout(t);
      if (!res.ok) {
        const txt = await res.text().catch(() => "");
        return { ok: false, error: `tavily HTTP ${res.status}: ${txt.slice(0, 200)}` };
      }
      const data = await res.json();
      return { ok: true, data };
    } catch (err) {
      clearTimeout(t);
      return { ok: false, error: `tavily fetch failed: ${(err as Error).message}` };
    }
  }
}
