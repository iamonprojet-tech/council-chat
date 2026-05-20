// Types fondamentaux pour l'infrastructure MCP de boby.
// Phase 2.2 S2.a — voir docs/COUNCIL_STRATEGY_v0.4.md §4.
//
// Important : ce module pose les TYPES et le REGISTRE. Aucun outil
// MCP n'est branché ici. Le branchement effectif (DuckDuckGo, Brave,
// Perplexity) se fera dans des PRs séparées qui dépendent de ces types.
//
// Référence : https://modelcontextprotocol.io/

/** Identifiant logique d'un serveur MCP. */
export type MCPServerId = string;

/**
 * Catégorie d'un outil MCP — sert au security layer pour appliquer
 * des règles par catégorie (web peut nécessiter budget, file peut
 * nécessiter allowlist de chemins, etc.).
 */
export type MCPToolCategory =
  | "web-search"
  | "web-fetch"
  | "filesystem"
  | "shell"
  | "memory"
  | "time"
  | "git"
  | "code-context"
  | "external-api"
  | "other";

/** Sévérité d'un outil pour le Policy Engine. */
export type MCPToolRiskLevel = "low" | "medium" | "high";

/** Description publique d'un outil exposé par un MCP server. */
export interface MCPToolDescriptor {
  /** Nom de l'outil (unique au sein du serveur). */
  name: string;
  /** Description humaine. */
  description: string;
  /** Catégorie pour le security layer. */
  category: MCPToolCategory;
  /** Niveau de risque déclaré. */
  risk: MCPToolRiskLevel;
  /**
   * Schéma JSON Schema des paramètres acceptés.
   * Le moteur valide chaque appel contre ce schéma.
   */
  parametersSchema: Record<string, unknown>;
  /** Outil désactivé par défaut (opt-in requis dans la policy). */
  defaultDisabled?: boolean;
}

/** Résultat brut d'un appel d'outil MCP. */
export interface MCPToolCallResult {
  /** Réussite ou échec. */
  ok: boolean;
  /** Contenu de la réponse (texte ou structuré). */
  content: unknown;
  /** Erreur éventuelle (si !ok). */
  error?: string;
  /** Latence de l'appel (ms). */
  latencyMs: number;
  /** Coût estimé (USD), optionnel — utile pour Perplexity. */
  estimatedCostUsd?: number;
  /** Sanitisation appliquée au contenu avant retour ? */
  sanitized?: boolean;
  /** Warnings de la sanitisation (URLs suspectes, etc.). */
  sanitizationWarnings?: string[];
}

/**
 * Contrat d'un serveur MCP intégré à boby.
 * Un serveur peut exposer N outils. Chaque outil est validé contre
 * son schéma avant appel, et son résultat passe par la sanitisation
 * (safety/message_validation + prompt_injection) avant retour.
 */
export interface MCPServer {
  /** Identifiant unique du serveur. */
  readonly id: MCPServerId;
  /** Nom lisible pour l'UI. */
  readonly displayName: string;
  /** Description du serveur. */
  readonly description: string;
  /** Liste statique des outils exposés. */
  listTools(): MCPToolDescriptor[];
  /**
   * Appelle un outil. Le moteur d'appel (callMCPTool) gère :
   * - validation paramètres
   * - vérification policy (budget, allowlist)
   * - sanitisation du résultat
   * - audit log
   */
  call(toolName: string, params: Record<string, unknown>): Promise<MCPToolCallResult>;
  /** Vérifie la disponibilité du serveur (clés, connectivité). */
  healthCheck(): Promise<MCPServerHealth>;
}

export interface MCPServerHealth {
  ok: boolean;
  detail: string;
  /** True si la non-disponibilité est due à une clé manquante. */
  needsConfig?: boolean;
  /** Variable d'env attendue (informatif). */
  expectedEnv?: string;
}

/**
 * Policy d'utilisation d'un MCP au sein d'un projet. Permet à Bibi
 * de configurer finement quels outils sont autorisés où.
 */
export interface MCPProjectPolicy {
  projectId: string;
  /** Serveurs MCP autorisés pour ce projet (allowlist). */
  allowedServers: MCPServerId[];
  /** Outils spécifiquement bloqués (par "serverId:toolName"). */
  blockedTools: string[];
  /**
   * Outils explicitement activés ("serverId:toolName").
   * REQUIS pour les outils marqués `defaultDisabled: true` — l'allowlist
   * serveur seule ne suffit pas. Suite à audit Codex 2026-05-20 :
   * sans cette opt-in, un outil `defaultDisabled` était utilisable dès
   * que le serveur était dans `allowedServers`.
   */
  enabledTools?: string[];
  /** Budget max d'appels par heure (tous outils confondus). */
  maxCallsPerHour: number;
  /** Budget max $/jour (pour les outils payants). */
  maxUsdPerDay: number;
}

/** Policy par défaut — restrictive, opt-in nécessaire pour outils. */
export const DEFAULT_MCP_POLICY: Omit<MCPProjectPolicy, "projectId"> = {
  allowedServers: [],         // aucun serveur par défaut
  blockedTools: [],
  enabledTools: [],           // aucun defaultDisabled autorisé sans opt-in
  maxCallsPerHour: 60,
  maxUsdPerDay: 0,            // 0 = aucun outil payant autorisé
};
