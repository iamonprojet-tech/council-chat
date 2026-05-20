// MCP server "Brave Search" — Phase 2.2 S2.c.
// Web search avec clé gratuite (2000 req/mois) via brave.com/search/api.
//
// Activé uniquement si BRAVE_SEARCH_API_KEY est présent dans l'env
// (ou récupéré depuis le Keychain par auth.ts plus tard).
// healthCheck() retourne needsConfig=true sinon, sans crasher.

import type {
  MCPServer,
  MCPServerHealth,
  MCPToolCallResult,
  MCPToolDescriptor,
} from "./types.ts";

const ENDPOINT = "https://api.search.brave.com/res/v1/web/search";

interface BraveResponse {
  web?: {
    results?: Array<{
      title?: string;
      url?: string;
      description?: string;
      age?: string;
    }>;
  };
  query?: { original?: string };
}

const searchTool: MCPToolDescriptor = {
  name: "search",
  description:
    "Recherche web Brave (free tier 2000 req/mois). Plus complet que " +
    "DuckDuckGo Instant Answer. Renvoie les top 10 résultats organiques.",
  category: "web-search",
  risk: "low",
  parametersSchema: {
    type: "object",
    additionalProperties: false,
    required: ["query"],
    properties: {
      query: {
        type: "string",
        minLength: 1,
        maxLength: 500,
        description: "Requête de recherche",
      },
      count: {
        type: "integer",
        minimum: 1,
        maximum: 20,
        description: "Nombre de résultats (défaut 10)",
      },
    },
  },
};

export class BraveSearchMCPServer implements MCPServer {
  readonly id = "brave-search";
  readonly displayName = "Brave Search";
  readonly description = "Web search Brave (clé free tier, 2000 req/mois)";

  private get apiKey(): string | undefined {
    return process.env.BRAVE_SEARCH_API_KEY;
  }

  listTools(): MCPToolDescriptor[] {
    return [searchTool];
  }

  async call(toolName: string, params: Record<string, unknown>): Promise<MCPToolCallResult> {
    if (toolName !== "search") {
      return {
        ok: false, content: null, error: `outil inconnu : ${toolName}`, latencyMs: 0,
      };
    }
    const key = this.apiKey;
    if (!key) {
      return {
        ok: false,
        content: null,
        error: "BRAVE_SEARCH_API_KEY absente — Brave Search désactivé",
        latencyMs: 0,
      };
    }
    const query = typeof params.query === "string" ? params.query : "";
    if (!query.trim()) {
      return { ok: false, content: null, error: "query vide", latencyMs: 0 };
    }
    // Cap runtime suite audit Codex/Gemini.
    if (query.length > 500) {
      return {
        ok: false, content: null,
        error: `query trop longue (${query.length} > 500)`, latencyMs: 0,
      };
    }
    // Cap count : schema limite à 20, double check runtime.
    const requestedCount = typeof params.count === "number" ? params.count : 10;
    if (requestedCount < 1 || requestedCount > 20 || !Number.isInteger(requestedCount)) {
      return {
        ok: false, content: null,
        error: `count invalide : ${requestedCount} (entre 1 et 20)`, latencyMs: 0,
      };
    }
    const count = requestedCount;
    const url =
      ENDPOINT +
      `?q=${encodeURIComponent(query)}&count=${count}`;

    const t0 = Date.now();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    try {
      const r = await fetch(url, {
        method: "GET",
        headers: {
          Accept: "application/json",
          "X-Subscription-Token": key,
        },
        signal: controller.signal,
      });
      if (!r.ok) {
        return {
          ok: false,
          content: null,
          error: `Brave HTTP ${r.status}`,
          latencyMs: Date.now() - t0,
        };
      }
      // Timeout couvre aussi r.json() (suite audit Codex).
      const json = (await r.json()) as BraveResponse;
      return {
        ok: true,
        content: formatBraveResponse(query, json),
        latencyMs: Date.now() - t0,
      };
    } catch (err) {
      return {
        ok: false,
        content: null,
        error: `fetch Brave échec : ${err instanceof Error ? err.message : String(err)}`,
        latencyMs: Date.now() - t0,
      };
    } finally {
      clearTimeout(timeout);
    }
  }

  async healthCheck(): Promise<MCPServerHealth> {
    if (!this.apiKey) {
      return {
        ok: false,
        detail: "BRAVE_SEARCH_API_KEY absente — récupère une clé free " +
                "tier sur https://brave.com/search/api/",
        needsConfig: true,
        expectedEnv: "BRAVE_SEARCH_API_KEY",
      };
    }
    return { ok: true, detail: "Brave Search configuré" };
  }
}

function formatBraveResponse(query: string, r: BraveResponse): string {
  const parts: string[] = [`Résultats Brave Search pour : « ${query} »`, ""];
  const results = r.web?.results ?? [];
  if (results.length === 0) {
    parts.push("(aucun résultat)");
    return parts.join("\n");
  }
  results.forEach((res, i) => {
    parts.push(`**${i + 1}. ${res.title ?? "(sans titre)"}**`);
    if (res.url) parts.push(res.url);
    if (res.age) parts.push(`âge : ${res.age}`);
    if (res.description) parts.push(res.description);
    parts.push("");
  });
  return parts.join("\n");
}
