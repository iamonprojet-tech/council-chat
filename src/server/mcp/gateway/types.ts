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

import type { AuthoritativeContext } from "../../broker/broker.ts";

// Brief 1 v0.90.0 — perplexity + boby_local ajoutés (boby_local n'est plus casté).
export type McpServerId =
  | "tavily"
  // Recherche web sans clé, confiée à Codex (adapters/web_search.ts).
  | "web"
  | "filesystem"
  | "github"
  | "gmail"
  | "playwright"
  | "e2b"
  | "e2b_sandbox"
  | "perplexity"
  | "boby_local"
  | "git"
  | "gh"
  | "npm"
  // v0.97 — Browser Agent (Stagehand + Browserbase, sémantique)
  | "browser_agent"
  // Spec 006 — questions à l'humain (aucun effet externe : Telegram + cockpit)
  | "ask_human"
  // Spec 009 — bibliothèque de skills (local, lecture + écriture gatée)
  | "skills_local"
  // Spec 025 — propositions au courtier d'effets (gate broker.enabled)
  | "broker"
  // Spec 025 — lectures GitHub par le jeton de lecture du courtier (gate broker.enabled)
  | "github_read";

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
  /** Identité Continuity typée. Absente → résolution legacy `engine:`. */
  mission_id?: string;
  /** Spec 025 §5.2 : contexte d'origine construit par le serveur (boucle agentique), jamais par le modèle. */
  origin?: AuthoritativeContext;
  /** Appel HTTP direct : la conversation vient du client, l'effet n'est attribué à aucune mission ni workflow. */
  direct?: true;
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
  /** Externes : activation seulement si le gateway peut réellement les appeler. */
  call_state?: "callable" | "NOT_SUPPORTED";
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
