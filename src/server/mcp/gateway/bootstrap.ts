// PR-OMEGA PR-1 v0.86.0 — Bootstrap tools_registry depuis adapters built-in.
//
// Au démarrage du serveur, on synchronise tools_registry avec les tools
// déclarés par chaque adapter (tavily/playwright/filesystem/composio_github/
// boby_local/perplexity).

import { listKnownServers, getAdapter } from "./gateway.ts";
import { upsertEntry, type ToolCategory, type InstallStatus } from "./tools_registry.ts";
import { frToolDescription } from "./tool_descriptions_fr.ts";
import type { McpServerId } from "./types.ts";
import { db } from "../../db.ts";
import { getCredentialValue } from "./credentials.ts";
import { disabledCloudServerIds } from "./cloud_policy.ts";

// Mapping adapter built-in → env var attendue. Permet de charger les creds
// depuis la DB au boot et de marquer le tool ready sans nécessiter que
// Bibi recolle sa clé après chaque restart.
const ADAPTER_ENV_VAR: Record<string, string> = {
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
  browser_agent: "automation",
};

const SERVER_RISK: Record<string, "low" | "medium" | "high"> = {
  tavily: "low",
  filesystem: "medium",
  github: "high",
  gmail: "high",
  playwright: "medium",
  boby_local: "medium",
  perplexity: "low",
  browser_agent: "high",
};

const SERVER_TAGS: Record<string, string[]> = {
  tavily: ["search", "web", "research"],
  filesystem: ["files", "fs", "io"],
  github: ["github", "code", "vcs", "issues", "pr"],
  gmail: ["gmail", "email", "inbox", "communication", "google"],
  playwright: ["browser", "playwright", "scraping"],
  boby_local: ["self", "boby", "introspection"],
  perplexity: ["search", "web", "research", "deep-research", "sourced"],
  browser_agent: ["browser", "stagehand", "semantic", "automation", "cloud"],
};

// Tools high-impact = requires_confirm forcé au niveau server. Couvre :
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
  gmail: true,
  github: true,
  playwright: true,
};

// Hardening 28-mai M4 — Per-tool override de requires_confirm. Permet de
// désactiver la confirmation Bibi pour les tools read-only d'un service
// par ailleurs sensible (gmail reads = safe vs gmail writes = confirm).
// Si le tool_id est listé ici (false), il OVERRIDE le SERVER_REQUIRES_CONFIRM.
// Si absent, on hérite du SERVER_REQUIRES_CONFIRM.
//
// Stratégie : list explicit des tools 100% read-only de chaque service
// sensible. Tout ce qui modifie/envoie reste à requires_confirm=true (default).
const PER_TOOL_REQUIRES_CONFIRM: Record<string, boolean> = {
  // Gmail reads : safe, pas de side-effect.
  "gmail.GMAIL_FETCH_EMAILS": false,
  "gmail.GMAIL_FETCH_MESSAGE_BY_ID": false,
  "gmail.GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID": false,
  "gmail.GMAIL_FETCH_MESSAGE_BY_THREAD_ID": false,
  "gmail.GMAIL_LIST_THREADS": false,
  "gmail.GMAIL_GET_THREAD": false,
  "gmail.GMAIL_SEARCH_EMAILS": false,
  "gmail.GMAIL_GET_PROFILE": false,
  "gmail.GMAIL_LIST_LABELS": false,
  "gmail.GMAIL_GET_ATTACHMENT": false,
  // GitHub reads (Composio).
  "github.GITHUB_GET_A_REPOSITORY": false,
  "github.GITHUB_GET_AN_ISSUE": false,
  "github.GITHUB_GET_A_PULL_REQUEST": false,
  "github.GITHUB_LIST_REPOSITORY_ISSUES": false,
  "github.GITHUB_LIST_PULL_REQUESTS": false,
  "github.GITHUB_LIST_COMMITS_ON_A_PULL_REQUEST": false,
  "github.GITHUB_GET_REPOSITORY_CONTENT": false,
};

// Capability `external_write` ajoutée au niveau server pour les tools qui
// peuvent modifier de l'état externe (au-delà du local FS / search). Important
// pour canAutoApprove() : un seul step avec external_write → reste pending.
//
// Hardening 28-mai M4 — Per-tool override capabilities. Les reads safe de
// gmail/github n'ont PAS external_write, donc canAutoApprove peut les
// autoriser en bypass.
const SERVER_EXTRA_CAPABILITIES: Record<string, Array<"external_write" | "monetary" | "irreversible">> = {
  gmail: ["external_write"],
  github: ["external_write"],
  playwright: ["external_write"],
};

// Tools read-only explicites : on retire `external_write` même si le server
// l'a par défaut. Ces tools peuvent passer canAutoApprove.
const PER_TOOL_READ_ONLY: ReadonlySet<string> = new Set(
  Object.keys(PER_TOOL_REQUIRES_CONFIRM).filter((k) => PER_TOOL_REQUIRES_CONFIRM[k] === false),
);

// Hardening UX 28-mai post-test live council — Bibi a tapé "quel est mon
// dernier mail" et tous les LLMs ont proposé un workflow gmail.GMAIL_FETCH_EMAILS
// qui restait en pending_approval (parce que server gmail = risk=high force
// auto-approve OFF). C'est friction inutile pour de la lecture safe.
// Override per-tool : reads safe = risk=low → éligibles auto-approve →
// workflow.planned direct → exec fire-and-forget → résultat retourné à l'IA
// sans clic intermédiaire.
const PER_TOOL_RISK_OVERRIDE: Record<string, "low" | "medium" | "high"> = {
  // Gmail reads safe
  "gmail.GMAIL_FETCH_EMAILS": "low",
  "gmail.GMAIL_FETCH_MESSAGE_BY_ID": "low",
  "gmail.GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID": "low",
  "gmail.GMAIL_FETCH_MESSAGE_BY_THREAD_ID": "low",
  "gmail.GMAIL_LIST_THREADS": "low",
  "gmail.GMAIL_GET_THREAD": "low",
  "gmail.GMAIL_SEARCH_EMAILS": "low",
  "gmail.GMAIL_GET_PROFILE": "low",
  "gmail.GMAIL_LIST_LABELS": "low",
  "gmail.GMAIL_GET_ATTACHMENT": "low",
  // GitHub reads (Composio)
  "github.GITHUB_GET_A_REPOSITORY": "low",
  "github.GITHUB_GET_AN_ISSUE": "low",
  "github.GITHUB_GET_A_PULL_REQUEST": "low",
  "github.GITHUB_LIST_REPOSITORY_ISSUES": "low",
  "github.GITHUB_LIST_PULL_REQUESTS": "low",
  "github.GITHUB_LIST_COMMITS_ON_A_PULL_REQUEST": "low",
  "github.GITHUB_GET_REPOSITORY_CONTENT": "low",
};

// Adapters qui nécessitent un credential externe : install_status reste
// "pending" tant que la clé n'est pas présente dans l'env. La section
// Agency filtre sur "ready" → ces tools ne seront pas listés à l'IA si la
// clé manque (anti-halluc : ne pas promettre ce qu'on ne peut pas tenir).
function installStatusFor(sid: McpServerId): InstallStatus {
  const envName = ADAPTER_ENV_VAR[sid];
  if (envName) {
    const stored = process.env[envName] ?? loadStoredCredential(String(sid));
    if (stored && !process.env[envName]) process.env[envName] = stored;
    return stored ? "ready" : "pending";
  }
  if (sid === "gmail") return process.env.COMPOSIO_GMAIL_MCP_URL ? "ready" : "pending";
  if (sid === "github") return process.env.COMPOSIO_GITHUB_MCP_URL ? "ready" : "pending";
  if (sid === "browser_agent") {
    return process.env.BROWSERBASE_API_KEY && process.env.BROWSERBASE_PROJECT_ID
      ? "ready"
      : "pending";
  }
  return "ready";
}

function disableUnavailableCloudTools(): void {
  const serverIds = disabledCloudServerIds();
  if (serverIds.length === 0) return;
  try {
    const placeholders = serverIds.map(() => "?").join(", ");
    db.prepare(
      `UPDATE tools_registry SET install_status = 'disabled' WHERE server_id IN (${placeholders})`,
    ).run(...serverIds);
  } catch {
    // Table absente pendant certains tests de bootstrap : no-op sûr.
  }
}

let bootstrapped = false;

export function bootstrapToolsRegistry(): { count: number; servers: McpServerId[] } {
  if (bootstrapped) {
    return { count: 0, servers: [] };
  }
  bootstrapped = true;
  disableUnavailableCloudTools();
  // Hardening 28-mai — Async connect en background pour récupérer la VRAIE
  // liste de tools (au lieu du defaultToolsHint qui est conservateur, ex.
  // Composio Gmail = 11 hint vs 60+ live). Le connect peut prendre 1-3s par
  // adapter ; on lance en parallèle et on re-upsert quand chacun finit.
  // Sync upsert d'abord avec le hint (rétro-compat), puis async refresh.
  void asyncRefreshAdaptersFromLive();
  let count = 0;
  const servers: McpServerId[] = [];
  for (const sid of listKnownServers()) {
    const adapter = getAdapter(sid);
    if (!adapter) continue;
    servers.push(sid);
    const category = SERVER_CATEGORY[sid] ?? "dev";
    const risk = SERVER_RISK[sid] ?? "low";
    const tags = SERVER_TAGS[sid] ?? [];
    const serverRequiresConfirm = SERVER_REQUIRES_CONFIRM[sid] ?? false;
    const installStatus = installStatusFor(sid);
    const serverExtraCaps = SERVER_EXTRA_CAPABILITIES[sid] ?? [];
    for (const tool of adapter.listTools()) {
      // tool.name peut être "tavily.search" déjà ou juste "search" — on
      // garde tel quel pour rester fidèle au listing de l'adapter.
      const baseCaps: Array<"credential_required"> = tool.requiredScopes.length > 0 ? ["credential_required"] : [];
      // M4 — override per-tool : reads safe (gmail/github GET) skip confirm
      // ET skip external_write capability → éligible canAutoApprove.
      const perToolConfirm = Object.prototype.hasOwnProperty.call(PER_TOOL_REQUIRES_CONFIRM, tool.name)
        ? PER_TOOL_REQUIRES_CONFIRM[tool.name]
        : undefined;
      const requiresConfirm = perToolConfirm !== undefined ? perToolConfirm : serverRequiresConfirm;
      const extraCaps = PER_TOOL_READ_ONLY.has(tool.name) ? [] : serverExtraCaps;
      // UX 28-mai — risk override per-tool : reads gmail/github en "low" pour
      // auto-approve sans clic Bibi.
      const toolRisk = PER_TOOL_RISK_OVERRIDE[tool.name] ?? risk;
      upsertEntry({
        tool_id: tool.name,
        server_id: sid,
        // Override FR pour les descriptions venant de serveurs externes EN.
        description: frToolDescription(tool.name, tool.description),
        required_scopes: tool.requiredScopes,
        category,
        capabilities: [...baseCaps, ...extraCaps],
        tags,
        source: "builtin",
        install_status: installStatus,
        risk_level: toolRisk,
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

// Async refresh : pour chaque adapter qui a un install_status="ready" (creds
// présents), connect() puis re-upsert tools_registry avec la VRAIE liste.
// Couvre le gap defaultToolsHint vs live (ex: Composio Gmail 11 vs 60+ tools).
// Best-effort : si un connect fail, on garde le hint.
async function asyncRefreshAdaptersFromLive(): Promise<void> {
  for (const sid of listKnownServers()) {
    const adapter = getAdapter(sid);
    if (!adapter) continue;
    if (installStatusFor(sid) !== "ready") continue; // skip si pas de creds
    try {
      const c = await adapter.connect({});
      if (!c.ok) continue;
      const liveTools = adapter.listTools();
      const category = SERVER_CATEGORY[sid] ?? "dev";
      const risk = SERVER_RISK[sid] ?? "low";
      const tags = SERVER_TAGS[sid] ?? [];
      const serverRequiresConfirm = SERVER_REQUIRES_CONFIRM[sid] ?? false;
      const serverExtraCaps = SERVER_EXTRA_CAPABILITIES[sid] ?? [];
      for (const tool of liveTools) {
        const baseCaps: Array<"credential_required"> = tool.requiredScopes.length > 0 ? ["credential_required"] : [];
        const perToolConfirm = Object.prototype.hasOwnProperty.call(PER_TOOL_REQUIRES_CONFIRM, tool.name)
          ? PER_TOOL_REQUIRES_CONFIRM[tool.name]
          : undefined;
        const requiresConfirm = perToolConfirm !== undefined ? perToolConfirm : serverRequiresConfirm;
        const extraCaps = PER_TOOL_READ_ONLY.has(tool.name) ? [] : serverExtraCaps;
        const toolRisk = PER_TOOL_RISK_OVERRIDE[tool.name] ?? risk;
        upsertEntry({
          tool_id: tool.name,
          server_id: sid,
          // Override FR (chemin async live : c'est ici qu'arrivent les 60+ gmail).
          description: frToolDescription(tool.name, tool.description),
          required_scopes: tool.requiredScopes,
          category,
          capabilities: [...baseCaps, ...extraCaps],
          tags,
          source: "builtin",
          install_status: "ready",
          risk_level: toolRisk,
          requires_confirm: requiresConfirm,
        });
      }
    } catch {
      // best-effort : skip cet adapter, garder le hint
    }
  }
}
