// PR-OMEGA PR-1 v0.86.0 — Bootstrap tools_registry depuis adapters built-in.
//
// Au démarrage du serveur, on synchronise tools_registry avec les tools
// déclarés par chaque adapter (tavily/playwright/filesystem/composio_github/
// boby_local/perplexity/e2b).

import { listKnownServers, getAdapter } from "./gateway.ts";
import { upsertEntry, type ToolCategory, type InstallStatus } from "./tools_registry.ts";
import type { McpServerId } from "./types.ts";
import { db } from "../../db.ts";
import { getCredentialValue } from "./credentials.ts";

// Mapping adapter built-in → env var attendue. Permet de charger les creds
// depuis la DB au boot et de marquer le tool ready sans nécessiter que
// Bibi recolle sa clé après chaque restart.
const ADAPTER_ENV_VAR: Record<string, string> = {
  e2b_sandbox: "E2B_API_KEY",
  higgsfield: "HIGGSFIELD_API_KEY",
  tavily: "TAVILY_API_KEY",
  perplexity: "PERPLEXITY_API_KEY",
};

/** Charge depuis tools_credentials la première clé pour ce service, ou
 *  null si aucune. Toléré single-user (boby = bibi).
 */
function loadStoredCredential(serviceName: string, fieldName = "api_key"): string | null {
  try {
    const row = db
      .prepare(
        "SELECT user_id FROM tools_credentials WHERE service_name = ? AND field_name = ? ORDER BY updated_at DESC LIMIT 1",
      )
      .get(serviceName, fieldName) as { user_id: string } | undefined;
    if (!row) return null;
    return getCredentialValue(row.user_id, serviceName, fieldName);
  } catch {
    return null;
  }
}

const SERVER_CATEGORY: Record<string, ToolCategory> = {
  tavily: "search",
  filesystem: "dev",
  github: "dev",
  gmail: "comms",
  playwright: "automation",
  boby_local: "dev",
  perplexity: "search",
  e2b: "dev",
  browser_agent: "automation",
  e2b_sandbox: "dev",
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
  browser_agent: "high",
  e2b_sandbox: "high",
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
  browser_agent: ["browser", "stagehand", "semantic", "automation", "cloud"],
  e2b_sandbox: ["sandbox", "e2b", "execution", "python", "node", "bash"],
};

// Tools high-impact = requires_confirm forcé au niveau server. Couvre :
//   - e2b : exec code arbitraire dans sandbox
//   - gmail : SEND/MODIFY/REPLY emails (les reads sont aussi confirm par
//             prudence — granularité per-tool en PR follow-up)
//   - github : create/update issues/PRs (idem reads par prudence)
//   - playwright : automation browser avec side-effects
//
// Trouvé par Gemini lors du triple-audit P3 : sans cette entrée, les tools
// gmail d'écriture (GMAIL_SEND_EMAIL...) avaient requires_confirm=false,
// permettant à l'IA d'envoyer un email sans validation Bibi. Hard breach.
// Granularité per-tool (gmail reads sans confirm) à raffiner en PR suivante
// quand on aura un PER_TOOL_REQUIRES_CONFIRM map.
const SERVER_REQUIRES_CONFIRM: Record<string, boolean> = {
  e2b: true,
  gmail: true,
  github: true,
  playwright: true,
};

// Capability `external_write` ajoutée au niveau server pour les tools qui
// peuvent modifier de l'état externe (au-delà du local FS / search). Important
// pour canAutoApprove() : un seul step avec external_write → reste pending.
// Trouvé par Gemini : sans ça, le critère blocking de canAutoApprove ne
// déclenchait jamais pour E2B/Gmail. Granularité per-tool TBD (gmail reads
// ne devraient pas avoir external_write, mais on est conservateur ici).
const SERVER_EXTRA_CAPABILITIES: Record<string, Array<"external_write" | "monetary" | "irreversible">> = {
  e2b: ["external_write"],
  gmail: ["external_write"],
  github: ["external_write"],
  playwright: ["external_write"],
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
    const extraCaps = SERVER_EXTRA_CAPABILITIES[sid] ?? [];
    for (const tool of adapter.listTools()) {
      // tool.name peut être "tavily.search" déjà ou juste "search" — on
      // garde tel quel pour rester fidèle au listing de l'adapter.
      const baseCaps: Array<"credential_required"> = tool.requiredScopes.length > 0 ? ["credential_required"] : [];
      upsertEntry({
        tool_id: tool.name,
        server_id: sid,
        description: tool.description,
        required_scopes: tool.requiredScopes,
        category,
        capabilities: [...baseCaps, ...extraCaps],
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
