// Interface commune à tous les connecteurs IA.
// Chaque fournisseur est branché par un adaptateur indépendant qui
// implémente ce contrat. Un connecteur non faisable proprement doit
// être livré en mock + documenté dans docs/CONNECTORS.md.

export type Tier = 0 | 1 | 2; // 0 mock | 1 stable (CLI/HTTP) | 2 experimental (web)

export interface ChatTurn {
  role: "user" | "assistant" | "system";
  name: string; // auteur lisible : 'Vous', 'Claude', 'Juge'...
  content: string;
}

/** Plan v3 2.5 — en-tête du bloc d'annonce des pièces jointes : tout ce qui suit est une pièce jointe, jamais le texte de Bibi. */
export const FILES_BLOCK_HEADER = "\n\n[Fichiers joints à ce message]\n";

export interface AskRequest {
  /** Le nouveau message à traiter. */
  prompt: string;
  /** Contexte antérieur que le connecteur doit prendre en compte. */
  history: ChatTurn[];
  /** Consigne système optionnelle (rôle dans le débat, etc.). */
  system?: string;
  /**
   * Tool_ids suggérés par le cerveau (routeur LLM). PUREMENT ADVISORY : ils
   * PRIORISENT les tools correspondants dans la section Agency du prompt
   * (jamais une whitelist d'exécution — la gateway reste maîtresse). Un tool_id
   * absent du registry est ignoré (output LLM = untrusted, AGENTS.md §1).
   * `undefined`/vide ⇒ comportement inchangé (0 régression, cf. flag OFF).
   */
  toolHints?: string[];
  /**
   * Dossier de contexte (v0.2.1) — si défini, les connecteurs capables
   * doivent l'utiliser comme `cwd` en lecture seule, avec un toolset
   * scoppé (Read/Glob/Grep ; PAS de WebSearch/WebFetch pour éviter
   * de mélanger code privé et web).
   */
  contextPath?: string;
  /** Atelier préparé par le serveur, jamais un chemin fourni par le navigateur. */
  atelierPath?: string;
  /**
   * Plan v3 2.5 — tour portant une pièce jointe (donnée non fiable) : les
   * connecteurs capables n'ouvrent aucun outil.
   */
  noTools?: boolean;
  /** false : les propositions d'outils ne sont pas lues à ce tour (débat, pièce jointe, relecture d'un résultat) ; leur consigne n'est pas envoyée. */
  agency?: boolean;
  /** Modèle choisi pour ce tour (validé contre MODEL_CATALOG par le connecteur). */
  model?: string;
  /** Annulation coopérative. */
  signal?: AbortSignal;
}

export interface ReplyProvenance {
  chosenModel: string | null;
  sentModel: string | null;
  returnedModel: string | null;
  source: string | null;
  usage: Record<string, number> | null;
  providerEstimatedUsd: number | null;
  measuredCostUsd: number | null;
}

export class InterruptedReplyError extends Error {}

export interface ReplyChunk {
  provenance?: Partial<ReplyProvenance>;
  delta: string;
  /**
   * PR-UX-V2 — Reasoning/thinking token émis par le modèle (extended thinking
   * Claude, reasoning OpenAI o-series, etc.). Optionnel et indépendant de
   * `delta` : un même chunk peut porter du contenu visible ET du thinking,
   * ou juste l'un des deux. Concaténé côté orchestrateur pour persistance.
   */
  thinking?: string;
}

/** Handle opaque renvoyé par sendMessage() et consommé par fetchReply(). */
export interface ReplyHandle {
  connectorId: string;
  sentModel?: string;
  /** Données internes propres à chaque connecteur. */
  internal: unknown;
}

export interface HealthStatus {
  ok: boolean;
  /** Message lisible affiché dans l'écran Settings. */
  detail: string;
  /** Binaire/endpoint/config de base présent, sans préjuger de l'inférence. */
  available?: boolean;
  /** Identité fournisseur confirmée, refusée, ou inconnue (`null`). */
  authenticated?: boolean | null;
  /** Une requête a réellement traversé sendMessage() puis fetchReply(). */
  inference_tested?: boolean;
  /** État terminal négatif, distinct d'un simple « non testé ». */
  failed?: boolean;
  /**
   * Empreinte de la configuration fournisseur au moment de la mesure. Sert à
   * INVALIDER un cache de disponibilité rechargé sous une autre configuration.
   * Absente sur les entrées écrites avant l'introduction du champ : elles sont
   * alors traitées comme non rechargeables, ce qui est le comportement sûr.
   */
  config_fingerprint?: string;
  /** Horodatage de la dernière vraie tentative d'inférence. */
  tested_at?: string;
  /** Le connecteur attend un login manuel de l'utilisateur. */
  needsLogin?: boolean;
  /** Explication en français simple, avec l'action à faire (affichée telle quelle). */
  reason?: string;
  /** Tier 2 : timestamp epoch ms jusqu'auquel le connecteur est en cooldown. */
  cooldownUntil?: number;
}

/**
 * Erreur levée par un connecteur Tier 2 quand il détecte un CAPTCHA,
 * un mur de login ou un rate-limit. L'orchestrateur NE réessaie PAS :
 * il bascule le connecteur en cooldown et alerte l'UI.
 */
export class CooldownError extends Error {
  readonly connectorId: string;
  readonly reason: "captcha" | "login-wall" | "rate-limit" | "blocked";
  readonly cooldownUntil: number;
  constructor(
    connectorId: string,
    reason: "captcha" | "login-wall" | "rate-limit" | "blocked",
    cooldownUntil: number,
  ) {
    super(`[${connectorId}] cooldown (${reason})`);
    this.name = "CooldownError";
    this.connectorId = connectorId;
    this.reason = reason;
    this.cooldownUntil = cooldownUntil;
  }
}

export interface Connector {
  /** Exécution native confinée dans l’atelier fourni par le serveur. */
  readonly supportsAtelier?: boolean;
  readonly id: string;
  readonly displayName: string;
  readonly tier: Tier;
  /** 'mock' | 'cli' | 'http' | 'web' — informatif pour l'UI. */
  readonly kind: string;
  /**
   * PR-CLEANUP v0.89.2 : true pour exclure du pool council UI sans
   * désactiver le connecteur (mock reste utilisable par tests, eval, et
   * workflows en mode mock).
   */
  readonly hideFromCouncil?: boolean;

  // --- Capacités déclarées ---
  requiresManualLogin(): boolean;
  supportsGroupDebate(): boolean;
  supportsStreaming(): boolean;

  // --- Cycle d'un échange ---
  /** Envoie le prompt au fournisseur. Renvoie un handle à passer à fetchReply. */
  sendMessage(req: AskRequest): Promise<ReplyHandle>;
  /** Récupère la réponse (en streaming si supporté). */
  fetchReply(handle: ReplyHandle): AsyncIterable<ReplyChunk>;
  /** Vérifie les prérequis locaux ; l'inférence représentative est sondée par le registre. */
  healthCheck(): Promise<HealthStatus>;
}

/** Vue sérialisable d'un connecteur, envoyée au frontend. */
export interface ConnectorInfo {
  id: string;
  displayName: string;
  tier: Tier;
  kind: string;
  experimental: boolean; // tier === 2
  requiresManualLogin: boolean;
  supportsGroupDebate: boolean;
  supportsStreaming: boolean;
  enabled: boolean; // false si kill switch actif ou Tier 2 globalement désactivé
  hideFromCouncil: boolean;
  /** Une demande explicite est possible ; ne certifie pas une réponse récente. */
  request_ready?: boolean;
  /** Modèles réellement proposés pour cette IA (absent : un seul modèle, non modifiable). */
  /** Cette IA peut lire une pièce jointe sans outils ouverts (sinon le serveur la retire du tour). */
  reads_attachments?: boolean;
  reads_images?: boolean;
  models?: { default: string; recommended: string; options: { id: string; label: string }[] };
  health: HealthStatus | null;
}
