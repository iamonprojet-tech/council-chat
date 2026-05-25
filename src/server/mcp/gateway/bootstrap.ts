// PR-OMEGA PR-1 v0.86.0 — Bootstrap tools_registry depuis adapters built-in.
//
// Au démarrage du serveur, on synchronise tools_registry avec les tools
// déclarés par chaque adapter (tavily/playwright/filesystem/composio_github/
// boby_local).

import { listKnownServers, getAdapter } from "./gateway.ts";
import { upsertEntry, type ToolCategory } from "./tools_registry.ts";
import type { McpServerId } from "./types.ts";

const SERVER_CATEGORY: Record<string, ToolCategory> = {
  tavily: "search",
  filesystem: "dev",
  github: "dev",
  playwright: "automation",
  boby_local: "dev",
  perplexity: "search",
  browser_agent: "automation",
  e2b_sandbox: "dev",
};

const SERVER_RISK: Record<string, "low" | "medium" | "high"> = {
  tavily: "low",
  filesystem: "medium",
  github: "high",
  playwright: "medium",
  boby_local: "medium",
  perplexity: "low",
  browser_agent: "high",
  e2b_sandbox: "medium",
};

const SERVER_TAGS: Record<string, string[]> = {
  tavily: ["search", "web", "research"],
  filesystem: ["files", "fs", "io"],
  github: ["github", "code", "vcs", "issues", "pr"],
  playwright: ["browser", "playwright", "scraping"],
  boby_local: ["self", "boby", "introspection"],
  perplexity: ["search", "web", "research", "deep-research", "sourced"],
  browser_agent: ["browser", "stagehand", "semantic", "automation", "cloud"],
  e2b_sandbox: ["sandbox", "e2b", "execution", "python", "node", "bash"],
};

let bootstrapped = false;

export function bootstrapToolsRegistry(): { count: number; servers: McpServerId[] } {
  if (bootstrapped) {
    return { count: 0, servers: [] };
  }
  bootstrapped = true;

  let count = 0;
  const servers: McpServerId[] = [];
  for (const sid of listKnownServers()) {
    const adapter = getAdapter(sid);
    if (!adapter) continue;
    servers.push(sid);
    const category = SERVER_CATEGORY[sid] ?? "dev";
    const risk = SERVER_RISK[sid] ?? "low";
    const tags = SERVER_TAGS[sid] ?? [];
    for (const tool of adapter.listTools()) {
      // tool.name peut être "tavily.search" déjà ou juste "search" — on
      // garde tel quel pour rester fidèle au listing de l'adapter.
      const isE2B = sid === "e2b_sandbox";
      const install_status = (isE2B && !process.env.E2B_API_KEY) ? "pending" : "ready";

      upsertEntry({
        tool_id: tool.name,
        server_id: sid,
        description: tool.description,
        required_scopes: tool.requiredScopes,
        category,
        capabilities: tool.requiredScopes.length > 0 ? ["credential_required"] : [],
        tags,
        source: "builtin",
        risk_level: risk,
        requires_confirm: isE2B ? true : false,
        install_status,
      });
      count++;
    }
  }
  return { count, servers };
}

export function _resetBootstrapForTest(): void {
  bootstrapped = false;
}
