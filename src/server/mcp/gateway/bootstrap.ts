// PR-OMEGA PR-1 v0.86.0 — Bootstrap tools_registry depuis adapters built-in.
//
// Au démarrage du serveur, on synchronise tools_registry avec les tools
// déclarés par chaque adapter (tavily/playwright/filesystem/composio_github/
// boby_local/perplexity/e2b).

import { listKnownServers, getAdapter } from "./gateway.ts";
import { upsertEntry, type ToolCategory, type InstallStatus } from "./tools_registry.ts";
import type { McpServerId } from "./types.ts";

const SERVER_CATEGORY: Record<string, ToolCategory> = {
  tavily: "search",
  filesystem: "dev",
  github: "dev",
  gmail: "comms",
  playwright: "automation",
  boby_local: "dev",
  perplexity: "search",
  e2b: "dev",
};

const SERVER_RISK: Record<string, "low" | "medium" | "high"> = {
  tavily: "low",
  filesystem: "medium",
  github: "high",
  gmail: "high",
  playwright: "medium",
  boby_local: "medium",
  perplexity: "low",
  e2b: "high",
};

const SERVER_TAGS: Record<string, string[]> = {
  tavily: ["search", "web", "research"],
  filesystem: ["files", "fs", "io"],
  github: ["github", "code", "vcs", "issues", "pr"],
  gmail: ["gmail", "email", "inbox", "communication", "google"],
  playwright: ["browser", "playwright", "scraping"],
  boby_local: ["self", "boby", "introspection"],
  perplexity: ["search", "web", "research", "deep-research", "sourced"],
  e2b: ["sandbox", "exec", "code", "python", "node", "bash", "firecracker"],
};

// Tools exec arbitraire = requires_confirm forcé. Note : pattern à étendre
// aux autres servers high-risk dans une PR follow-up (TAVILY/etc. restent
// false par défaut).
const SERVER_REQUIRES_CONFIRM: Record<string, boolean> = {
  e2b: true,
};

// Adapters qui nécessitent un credential externe : install_status reste
// "pending" tant que la clé n'est pas présente dans l'env. La section
// Agency filtre sur "ready" → ces tools ne seront pas listés à l'IA si la
// clé manque (anti-halluc : ne pas promettre ce qu'on ne peut pas tenir).
function installStatusFor(sid: McpServerId): InstallStatus {
  if (sid === "e2b") return process.env.E2B_API_KEY ? "ready" : "pending";
  if (sid === "gmail") return process.env.COMPOSIO_GMAIL_MCP_URL ? "ready" : "pending";
  return "ready";
}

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
    const requiresConfirm = SERVER_REQUIRES_CONFIRM[sid] ?? false;
    const installStatus = installStatusFor(sid);
    for (const tool of adapter.listTools()) {
      // tool.name peut être "tavily.search" déjà ou juste "search" — on
      // garde tel quel pour rester fidèle au listing de l'adapter.
      upsertEntry({
        tool_id: tool.name,
        server_id: sid,
        description: tool.description,
        required_scopes: tool.requiredScopes,
        category,
        capabilities: tool.requiredScopes.length > 0 ? ["credential_required"] : [],
        tags,
        source: "builtin",
        install_status: installStatus,
        risk_level: risk,
        requires_confirm: requiresConfirm,
      });
      count++;
    }
  }
  return { count, servers };
}

export function _resetBootstrapForTest(): void {
  bootstrapped = false;
}
