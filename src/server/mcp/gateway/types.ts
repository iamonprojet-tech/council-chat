// PR74 — MCP Gateway types.
//
// Note d'architecture : ce module porte le nom "MCP Gateway" mais
// n'implémente pas (encore) le protocole MCP JSON-RPC officiel. Il
// fournit l'API surface, la safety layer, l'audit chain, et l'UI.
// Le vrai protocole MCP (stdio / SSE) arrivera en PR75+ quand on
// branchera Filesystem, GitHub-Composio, Playwright, E2B.
//
// L'adaptateur Tavily appelle directement la REST API (pas MCP) pour PR74,
// mais respecte le contrat ToolAdapter pour qu'on puisse swap quand on
// aura le SDK officiel.

// Brief 1 v0.90.0 — perplexity + boby_local ajoutés (boby_local n'est plus casté).
export type McpServerId =
  | "tavily"
  | "filesystem"
  | "github"
  | "playwright"
  | "e2b"
  | "e2b_sandbox"
  | "perplexity"
  | "boby_local"
  // PR-PROJECTS v0.96 — Higgsfield (générateur vidéo IA, REST)
  | "higgsfield"
  // v0.97 — Browser Agent (Stagehand + Browserbase, sémantique)
  | "browser_agent"
  // PR-V100 — Browser Extension boby-bridge (pilote tabs SaaS via WS)
  | "browser_extension";

export interface ToolSpec {
  /** Identifiant du tool, ex: "tavily.search". */
  name: string;
  /** Description courte affichée dans la UI. */
  description: string;
  /** Scopes que ce tool exige pour être appelé. */
  requiredScopes: string[];
}

export interface ToolCallRequest {
  server: McpServerId;
  tool: string;
  args: Record<string, unknown>;
  /** Identifiant de la conversation (pour scope lookup). */
  conversationId: string;
}

export interface ToolCallResult {
  ok: boolean;
  data?: unknown;
  error?: string;
}

export interface ServerStatus {
  id: McpServerId;
  connected: boolean;
  /** True si l'utilisateur a activé ce serveur pour la conv courante. */
  enabledForConv: boolean;
  /** Tools déclarés par le serveur. */
  tools: ToolSpec[];
  /** Scopes actuellement accordés pour cette conv. */
  grantedScopes: string[];
  /** Erreur de connexion / dernière. */
  lastError?: string;
}

export interface ToolAdapter {
  readonly id: McpServerId;
  /** Initialise la connexion. Idempotent. */
  connect(config?: Record<string, unknown>): Promise<{ ok: boolean; error?: string }>;
  /** Liste les tools disponibles. */
  listTools(): ToolSpec[];
  /** Exécute un tool. Le safety check est fait AVANT en amont, pas ici. */
  call(tool: string, args: Record<string, unknown>): Promise<ToolCallResult>;
  /** True si la connexion est vivante. */
  isConnected(): boolean;
}

export interface SafetyDecision {
  allow: boolean;
  reason: string;
  /** Severity du refus si denied (pour audit). */
  severity?: "low" | "medium" | "high" | "critical";
}

export interface SafetyContext {
  /** Toggle UI ON pour ce serveur dans cette conv ? */
  serverEnabledForConv: boolean;
  /** Scopes que la conv a explicitement accordés. */
  grantedScopes: string[];
  /** Scopes que ce tool exige. */
  requiredScopes: string[];
}
