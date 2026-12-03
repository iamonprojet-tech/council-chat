// Protocole temps réel backend → frontend (WebSocket).
import type { Message, MsgStatus } from "./db.ts";
import type { ProviderQuota } from "./usage/quotas.ts";
import type { Mission } from "./mission/types.ts";

export type ServerEvent =
  | { type: "message.created"; message: Message }
  | { type: "message.chunk"; messageId: string; delta: string }
  | { type: "message.chunk.batch"; messageId: string; delta: string }
  | { type: "message.thinking"; messageId: string; delta: string }
  | { type: "message.done"; messageId: string; status: MsgStatus; thinking?: string | null; meta?: Record<string, unknown>; content?: string }
  /** Métadonnées d'un message complétées après sa fin (demande d'accord créée ou écartée). */
  | { type: "message.meta"; messageId: string; meta: Record<string, unknown> }
  /** `links` (bureau v3) : réponses abouties transmises au début du tour, de leur auteur à qui les reçoit. */
  | { type: "round.start"; round: number; label: string; totalAgents?: number; links?: Array<{ from: string; to: string }> }
  | {
      type: "cooldown";
      connectorId: string;
      connectorName: string;
      reason: string;
      until: number;
    }
  | { type: "error"; message: string; conversationId?: string; detail?: string; clientRequestId?: string; refused?: boolean }
  /** Titre dérivé du 1er message utilisateur (cf conversation_title.ts). */
  | { type: "conversation.renamed"; conversationId: string; title: string }
  /**
   * Le mode persisté a été réaligné sur le mode réellement joué. Sans cet
   * événement, la sidebar gardait le mode figé à la création (une conversation
   * de débat s'affichait DIRECT) jusqu'au rechargement.
   */
  | { type: "conversation.mode_changed"; conversationId: string; mode: string }
  /** Le projet auto-créé est désormais la cible durable de la conversation. */
  | { type: "conversation.project_bound"; conversationId: string; projectId: string }
  | { type: "turn.complete"; conversationId: string }
  /** « Confier un projet » : nouvel état d'une mission (mission/routes.ts). */
  | { type: "mission.updated"; mission: Mission }
  | { type: "discussion.stopped"; conversationId: string }
  | {
      type: "executor.log";
      workOrderId?: string;
      runId: string;
      stream: "stdout" | "stderr" | "sys";
      line: string;
    }
  | {
      type: "executor.status";
      workOrderId?: string;
      runId: string;
      // `review` : run sandbox terminé, diff capturé, en attente de décision.
      status: "queued" | "running" | "done" | "error" | "review";
      exitCode: number | null;
    }
  | {
      // Boby builder — progression du moteur multi-IA générique (mode 'projet').
      type: "engine.phase";
      runId: string;
      phase: "plan" | "execute" | "verify" | "review" | "deliver";
      status: "started" | "done" | "error";
      detail?: string;
      /** Bureau v3 : IA qui mènent la phase (identifiants de connecteur), quand le moteur les connaît. */
      agents?: string[];
    }
  | {
      // Spec 007 — changement de palier du garde-fou gradué (best-effort, badges).
      type: "run.guard";
      surface: "agentic" | "engine";
      runId: string;
      level: "healthy" | "steering" | "constrained" | "stopped";
      reason: string | null;
    }
  | {
      // LE CERVEAU (v1) — décision du routeur LLM (émis seulement quand le
      // cerveau est actif : observabilité du routing).
      type: "routing.classified";
      mode: "direct" | "debate" | "discussion" | "boss" | "group";
      kind: "answer" | "act";
      risk: "low" | "medium" | "high";
      reason: string;
    }
  | {
      // LE CERVEAU (v1) — une action risquée a été routée mais N'EST PAS exécutée :
      // filet humain intérimaire (sandbox egress absent, audit 2026-06-05).
      type: "routing.requires_approval";
      intent: string;
      risk: "low" | "medium" | "high";
      reason: string;
    }
  | {
      // GROUNDING deep_search — des sources web ont été injectées avant le council
      // (mode direct/boby). Observabilité : nb de sources/findings + verdict du scan
      // anti-injection. Émis seulement quand le grounding est actif et a produit un bloc.
      type: "search.grounding";
      conversationId: string;
      sourceCount: number;
      flagged: boolean;
    }
  | {
      // Spec 008 — pont hooks CLI : une frontière de hook acceptée (timeline d'outils).
      // Redigé, ordonné par `seq`, un message par trame acceptée.
      type: "cli.hook";
      runId: string;
      kind: CliRunKind;
      seq: number;
      ts: string;
      event: string;
      toolName?: string;
      toolUseId?: string;
      decision?: "allow" | "deny";
      reason?: string;
      /** Bureau v3 : IA qui agit (identifiant de connecteur) ; absente si inconnue. */
      agent?: string;
      /** Kind `agentic` : run agentique piloté. */
      parentRunId?: string;
      /** `PreToolUse` : objet court filtré (bureau_object.ts), WebSocket seulement. */
      object?: string;
      /** `PostToolUse` d'un sous-agent lancé en arrière-plan : il travaille encore, jusqu'à `SubagentStop`. */
      background?: true;
    }
  | {
      // Spec 008 — jauge de contexte et coût (statusLine ou `result`). Le dernier état gagne.
      type: "cli.context";
      runId: string;
      usedTokens: number;
      windowSize: number;
      usedPct: number;
      costUsd: number | null;
      /** Bureau v3 : IA qui agit (identifiant de connecteur) ; absente si inconnue. */
      agent?: string;
      /** Kind `agentic` : run agentique piloté. */
      parentRunId?: string;
    }
  | {
      // Spec 008 — état du run déduit des hooks, sans heuristique sur le texte.
      type: "cli.state";
      runId: string;
      state: CliRunState;
      sessionId?: string;
      notificationType?: string;
      /** Bureau v3 : IA qui agit (identifiant de connecteur) ; absente si inconnue. */
      agent?: string;
      /** Kind `agentic` : run agentique piloté. */
      parentRunId?: string;
    }
  /** Jauges de crédits : nouvel état d'une IA quand son relevé change (usage/quotas.ts). */
  | {
      // Bureau v3 : début puis fin d'un outil d'un run agentique (jamais `args` ni résultat).
      type: "agentic.tool";
      runId: string;
      agentIds: string[];
      fnName: string;
      phase: "start" | "end";
      /** Seulement à `end`. */
      ok?: boolean;
      at: string;
      /** Seulement à `start` : objet court filtré (bureau_object.ts). */
      object?: string;
    }
  | { type: "quota.update"; provider: ProviderQuota }
  /** Temps réel (live.ts) : transitions, identifiants et statut seulement ; le client relit l'API. */
  | { type: "agentic.run"; runId: string; status: string; missionId?: string }
  /** `agentIds` (bureau v3) : à la création seulement, avant que la relecture ne le connaisse. */
  | { type: "workflow.update"; workflowId: string; status: string; agentIds?: string[] }
  | { type: "engine.run"; runId: string; status: string }
  | { type: "routine.run"; routineId: string; runId: string; status: string }
  | { type: "to_validate.changed" }
  /** L'état des IA vient d'être revérifié : l'écran relit la liste (sinon il gardait celui du lancement). */
  | { type: "connectors.changed" };

/** Spec 008 — qui a lancé le CLI (policy lecture seule pour council/chat/reviewer). */
export type CliRunKind = "executor" | "job" | "reviewer" | "council" | "chat" | "agentic" | "atelier";

/** Spec 008 — états exposés au cockpit (`registered` n'est jamais émis). */
export type CliRunState =
  | "started"
  | "working"
  | "waiting_permission"
  | "waiting_human"
  | "compacting"
  | "stopped"
  | "ended";

export type Emit = (e: ServerEvent) => void;

/** Commande envoyée par le client sur la WebSocket. */
export interface SendCommand {
  type: "send";
  clientRequestId?: string;
  conversationId: string;
  mode: "direct" | "group" | "debate" | "discussion" | "boss" | "agentique" | "projet" | "boby";
  text: string;
  participantIds: string[];
  judgeId?: string;
  /**
   * Liaison de cible fournie par l'UI avant un tour Projet. `null` signifie
   * création automatique ; le serveur la compare à conversation.project_id
   * avant tout appel IA.
   */
  expectedProjectId?: string | null;
  /** Plan v3 2.5 — pièces jointes déposées pour CE message (ids renvoyés par POST …/files). */
  fileIds?: string[];
  /** Modèle choisi par IA (id de connecteur → id de modèle du catalogue) ; absent = modèle par défaut. */
  models?: Record<string, string>;
  /** Plafond total de prises de parole (mode discussion uniquement, 1-10). */
  maxRounds?: number;
  /**
   * PR-UX-V2 — Si true, en mode débat/discussion, le système inclut le
   * thinking d'une IA dans le prompt de la suivante (sous balise
   * <agent_thinking>). Par défaut true en débat/discussion, false ailleurs.
   * Le client peut forcer la valeur via cette propriété.
   */
  shareThinking?: boolean;
  /**
   * Spec 006 — métadonnées posées sur le message utilisateur que le tour insère
   * (ex. `question_id`). Réservé au serveur : parseSendCommand ne le lit jamais.
   */
  meta?: Record<string, unknown>;
}

export interface StopCommand {
  type: "stop";
  conversationId: string;
}

export type ClientCommand = SendCommand | StopCommand;
