// MCP server "DuckDuckGo Search" — Phase 2.2 S2.b.
// Web search GRATUIT sans clé API. Pas de tracking, instant answers.
//
// API publique : https://api.duckduckgo.com/?q=...&format=json
//
// Limites :
// - Pas un "vrai" moteur full-text — DuckDuckGo Instant Answer ne
//   renvoie pas la liste complète de résultats organiques web. Pour
//   ça, il faudrait scraper html.duckduckgo.com, ce qu'on évite
//   (ToS + fragilité).
// - Pour des requêtes profondes, préférer Brave (S2.c) ou Perplexity
//   (S2.d).
// - Cette implémentation est volontairement minimaliste — l'objectif
//   est d'avoir UN outil web gratuit toujours disponible comme
//   fallback / couche 1.

import type {
  MCPServer,
  MCPServerHealth,
  MCPToolCallResult,
  MCPToolDescriptor,
} from "./types.ts";

const ENDPOINT = "https://api.duckduckgo.com/";
const USER_AGENT = "boby-council/0.4 (+https://github.com/iamonprojet-tech/council-chat)";

interface DDGResponse {
  AbstractText?: string;
  AbstractURL?: string;
  Heading?: string;
  Definition?: string;
  DefinitionURL?: string;
  Answer?: string;
  AnswerType?: string;
  RelatedTopics?: Array<{
    Text?: string;
    FirstURL?: string;
    Result?: string;
  }>;
}

const searchTool: MCPToolDescriptor = {
  name: "search",
  description:
    "Recherche web via DuckDuckGo Instant Answer (gratuit, sans clé). " +
    "Retourne un résumé textuel et quelques liens. Pour des recherches " +
    "approfondies, utiliser brave-search ou perplexity.",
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
        description: "Requête de recherche en langage naturel",
      },
    },
  },
};

export class DuckDuckGoMCPServer implements MCPServer {
  readonly id = "duckduckgo";
  readonly displayName = "DuckDuckGo Search";
  readonly description = "Web search gratuit sans clé (Instant Answer API)";

  listTools(): MCPToolDescriptor[] {
    return [searchTool];
  }

  async call(toolName: string, params: Record<string, unknown>): Promise<MCPToolCallResult> {
    if (toolName !== "search") {
      return {
        ok: false,
        content: null,
        error: `outil inconnu : ${toolName}`,
        latencyMs: 0,
      };
    }
    const query = typeof params.query === "string" ? params.query : "";
    if (!query.trim()) {
      return { ok: false, content: null, error: "query vide", latencyMs: 0 };
    }
    // Cap runtime suite audit Codex/Gemini : le schéma limite à 500 mais
    // on double-check au runtime (caller interne qui contourne le schéma
    // → DoS / quota burn possible).
    if (query.length > 500) {
      return {
        ok: false,
        content: null,
        error: `query trop longue (${query.length} > 500)`,
        latencyMs: 0,
      };
    }

    const url =
      ENDPOINT +
      `?q=${encodeURIComponent(query)}` +
      `&format=json&no_html=1&skip_disambig=1`;
    const t0 = Date.now();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    try {
      const r = await fetch(url, {
        method: "GET",
        headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
        signal: controller.signal,
      });
      if (!r.ok) {
        return {
          ok: false,
          content: null,
          error: `DDG HTTP ${r.status}`,
          latencyMs: Date.now() - t0,
        };
      }
      // Le timeout couvre AUSSI la lecture du body (r.json()), pas
      // seulement fetch(). Suite audit Codex : si serveur upstream
      // envoie un body lent, on doit pouvoir abort.
      const json = (await r.json()) as DDGResponse;
      return {
        ok: true,
        content: formatDDGResponse(query, json),
        latencyMs: Date.now() - t0,
      };
    } catch (err) {
      return {
        ok: false,
        content: null,
        error: `fetch DDG échec : ${err instanceof Error ? err.message : String(err)}`,
        latencyMs: Date.now() - t0,
      };
    } finally {
      clearTimeout(timeout);
    }
  }

  async healthCheck(): Promise<MCPServerHealth> {
    // Timeout 5s pour le healthcheck — éviter de bloquer le démarrage
    // si DDG est injoignable.
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5_000);
    try {
      const r = await fetch(ENDPOINT + "?q=ping&format=json", {
        method: "GET",
        headers: { "User-Agent": USER_AGENT },
        signal: controller.signal,
      });
      return r.ok
        ? { ok: true, detail: "DDG Instant Answer répond" }
        : { ok: false, detail: `DDG HTTP ${r.status}` };
    } catch (err) {
      return {
        ok: false,
        detail: `DDG injoignable : ${err instanceof Error ? err.message : String(err)}`,
      };
    } finally {
      clearTimeout(timeout);
    }
  }
}

function formatDDGResponse(query: string, r: DDGResponse): string {
  const parts: string[] = [`Résultats DuckDuckGo pour : « ${query} »`, ""];
  if (r.Heading) parts.push(`# ${r.Heading}`);
  if (r.Answer && r.AnswerType) {
    parts.push(`**Réponse directe (${r.AnswerType})** : ${r.Answer}`);
  }
  if (r.AbstractText) {
    parts.push("", r.AbstractText);
    if (r.AbstractURL) parts.push(`Source : ${r.AbstractURL}`);
  }
  if (r.Definition) {
    parts.push("", `**Définition** : ${r.Definition}`);
    if (r.DefinitionURL) parts.push(`Source : ${r.DefinitionURL}`);
  }
  const related = (r.RelatedTopics ?? [])
    .filter((t) => t && (t.Text || t.Result))
    .slice(0, 5);
  if (related.length > 0) {
    parts.push("", "**Sujets liés** :");
    for (const t of related) {
      const txt = t.Text ?? t.Result ?? "";
      const url = t.FirstURL ? ` (${t.FirstURL})` : "";
      parts.push(`- ${txt}${url}`);
    }
  }
  if (parts.length === 2) {
    parts.push("(aucun résultat utile retourné par DDG Instant Answer — " +
      "essaye brave-search ou perplexity)");
  }
  return parts.join("\n");
}
