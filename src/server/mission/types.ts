// Contrat « Confier un projet » : l'utilisateur écrit une phrase, Boby mène seul une mission courte
// (préparer, construire, faire relire par une autre IA, corriger) et ne revient que pour faire valider.
// Types seulement, sans logique ni import : le serveur les importe, l'interface aussi (`import type`).
//
// Routes (toutes authentifiées, JSON) :
//   POST /api/missions                 { request, conversationId? }  → 201 { mission }
//        Sans conversationId, une discussion neuve est créée (mode « boby »). Refus en phrase humaine :
//        409 { error } si un tour est déjà en cours dans la discussion, 503 { error } si aucune IA à atelier
//        (Claude ou Codex) n'est disponible.
//   GET  /api/missions                 → { missions: MissionSummary[] }   (« Mes projets », récentes d'abord)
//   GET  /api/missions/:id             → { mission }
//   POST /api/missions/:id/stop        → { mission }                      (arrêt réel en moins de 5 s)
//   POST /api/missions/:id/answer      MissionAnswer → { mission }        (« C'est bon », un changement, une réponse)
// Aucune route ne met en ligne : la mise en ligne reste celle de site_publish.ts, avec confirmation.
//
// Événement WebSocket, à chaque changement : { type: "mission.updated", mission: Mission }
// (à ajouter à ServerEvent dans src/server/protocol.ts et src/web/lib/types.ts). L'interface relit
// aussi GET /api/missions/:id à l'ouverture : la mission vit côté serveur, fermer la fenêtre ne l'arrête pas.
//
// Au redémarrage du serveur, une mission non terminée devient « interrupted », jamais « en cours » à vie.

/** planning, building, reviewing, fixing : en cours. ready : attend « C'est bon » ou un changement. done : acceptée. */
export type MissionState = "planning" | "building" | "reviewing" | "fixing" | "ready" | "done" | "stopped" | "failed" | "interrupted";

/** Étape affichée : 1 je prépare, 2 je construis, 3 une autre IA relit, 4 je corrige. */
export type MissionStep = 1 | 2 | 3 | 4;

/** Annonce de consommation, la même avant et pendant un projet (plancher et plafond comptés par les tests du conducteur). */
export const MISSION_ESTIMATE = "entre 3 et 12 appels à votre abonnement";

export const MISSION_STEPS: readonly [string, string, string, string] = ["Je prépare", "Je construis", "Une autre IA relit", "Je corrige"];

/** Un point qui doit marcher, écrit au plan (4 à 8), vérifiable sans goût (« le formulaire a un bouton Envoyer »). */
export interface MissionCriterion {
  id: string;
  text: string;
  status: "tenu" | "non_tenu" | "non_teste";
  /** Pourquoi, en une phrase courte, quand ce n'est pas tenu ou pas testé. */
  note?: string;
}

/** Constat certain des contrôles automatiques (sans IA, sans exécuter le code de la page). */
export interface MissionFinding {
  kind: "fichier_absent" | "fichier_vide" | "lien_casse" | "image_absente" | "script_invalide" | "formulaire_sans_envoi" | "page_vide" | "autre";
  /** Chemin dans le projet, s'il y en a un. */
  file?: string;
  /** Phrase en français courant, sans jargon. */
  message: string;
}

export interface MissionPlan {
  goal: string;
  /** Choix faits à la place de l'utilisateur, annoncés sans demander (« style sobre, 3 pages »). */
  choices: string[];
  criteria: MissionCriterion[];
}

/** Les trois lignes honnêtes de la fin. */
export interface MissionSummary3 {
  done: string;
  fixed: string;
  untested: string;
}

export interface Mission {
  id: string;
  conversationId: string;
  /** La phrase de l'utilisateur. */
  request: string;
  /** Titre court (« Site du salon de coiffure »). */
  title: string;
  state: MissionState;
  step: MissionStep;
  /** Phrase vivante : ce qui se passe en ce moment (« Je crée la page Contact »). */
  live: string;
  plan: MissionPlan | null;
  /** IA qui construit et IA qui relit (null : aucune autre IA disponible, dit honnêtement à la fin). */
  builder: { id: string; name: string };
  reviewer: { id: string; name: string } | null;
  /** Tours de construction faits et plafond. */
  turns: { used: number; max: number };
  /** Appels IA consommés par la mission, toutes IA confondues. */
  calls: number;
  /** Annonce de consommation (« environ 6 appels à votre abonnement ») ; durée affichée seulement une fois mesurée. */
  estimate: string;
  /** Derniers constats des contrôles automatiques. */
  findings: MissionFinding[];
  /** Problèmes relevés par la relecture dans la version gardée (une reprise ne la croit pas parfaite sans eux) ; absent des anciennes missions. */
  reviewProblems?: string[];
  /** La consigne complète du dernier changement ou de la dernière réponse (le plan n'en garde qu'un libellé court) ; absente des anciennes missions. */
  consigne?: string;
  /** Ajouté à la lecture seulement, jamais gardé : id de la mission plus récente de la discussion (le projet gardé est le sien). */
  remplaceePar?: string;
  /** Le projet gardé a une page à montrer (aperçu de la discussion). */
  hasPreview: boolean;
  /** Fin de mission : null tant que ce n'est pas prêt. */
  summary: MissionSummary3 | null;
  /** Une seule question, posée seulement sur un vrai choix, jointe au résultat. */
  question: string | null;
  /** Échec ou arrêt, en phrase humaine, sans nom de réglage. */
  error: string | null;
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

/** Ligne de « Mes projets ». */
export type MissionSummary = Pick<Mission, "id" | "conversationId" | "title" | "state" | "step" | "live" | "hasPreview" | "updatedAt">;

export type MissionAnswer =
  | { kind: "ok" }
  | { kind: "change"; text: string }
  | { kind: "reply"; text: string };

export interface CreateMissionBody {
  request: string;
  conversationId?: string;
}

// ---------------------------------------------------------------------------------------------------------
// Côté serveur seulement : la jointure entre le conducteur (src/server/mission/, fichiers neufs) et l'existant.
// Le conducteur ne connaît que ces dépendances ; src/server/mission/branchement.ts les fournit à partir de
// l'orchestrateur, et les tests du conducteur les remplacent par des faux (aucune IA lancée).

/** Résultat d'un tour de construction dans l'atelier de la discussion. */
export interface BuildTurnResult {
  /** done : réponse reçue ; error : panne de l'IA ; cooldown : IA en pause (quota) ; aborted : Stop. */
  status: "done" | "error" | "cooldown" | "aborted";
  /** Réponse de l'IA (son compte rendu), ou la phrase d'erreur. */
  text: string;
  /** Le dossier projet/ a changé pendant ce tour, et son état après le tour. */
  projectChanged: boolean;
  files: number;
  page: boolean;
  /** Message inséré dans la discussion pour ce tour (visible dans le fil, comme aujourd'hui). */
  messageId: string;
}

export interface MissionDeps {
  /**
   * Un tour par l'IA constructrice, AVEC atelier : le projet gardé est remis dans l'atelier, l'IA y
   * travaille, le projet est gardé à la fin (orchestrator.ts, runConnector). `system` s'ajoute aux
   * consignes habituelles de l'atelier.
   */
  buildTurn(input: { connectorId: string; prompt: string; system: string; signal: AbortSignal }): Promise<BuildTurnResult>;
  /**
   * Un appel texte SANS atelier et sans message dans la discussion (plan, relecture). Le contenu du
   * projet passé dans `prompt` doit y être balisé comme données non fiables, jamais comme consignes.
   */
  askText(input: { connectorId: string; prompt: string; system: string; signal: AbortSignal }): Promise<{ status: BuildTurnResult["status"]; text: string }>;
  /** Projet gardé de la discussion (conversation_project.ts). */
  readProject(conversationId: string): Map<string, Buffer>;
  /** Remplace le projet gardé (pour revenir à la meilleure version). */
  writeProject(conversationId: string, files: ReadonlyMap<string, Buffer>): void;
  /** IA disponibles pour la mission : la première à atelier construit, une autre relit. */
  participants(): Array<{ id: string; name: string; supportsAtelier: boolean }>;
  /** Diffuse l'état à l'interface (événement mission.updated) et met à jour la notification. */
  publish(mission: Mission): void;
  now(): Date;
}
