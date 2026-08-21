// State machine boby v3 — 21 états explicites pour le cycle de vie
// d'un job (intent mobile → DAG tâches → exécution → review → deploy).
//
// Référence : architecture v3 verrouillée (boby-architecture-school-finale).
// Toute transition non listée ici est REFUSÉE par appendRunEvent() — la
// validation est centralisée pour éviter qu'un code path divergent
// (ex: agent runner buggé) corrompe l'historique des jobs.
//
// Le graphe est volontairement explicite (pas de wildcards) : si tu
// veux ajouter une transition, ajoute-la ici, point. Pas de "magic
// terminal state detector" — DONE, CANCELLED, ROLLED_BACK sont
// déclarés explicitement comme terminaux.

/** Les 21 états canoniques. Énumération fermée. */
export const JOB_STATES = [
  "PENDING",
  "PARSED",
  "PREFLIGHT_ESTIMATED",
  "PLAN_READY",
  "AWAITING_APPROVAL",
  "ROUTED",
  "WORKTREE_READY",
  "RUNNING",
  "PATCH_READY",
  "CLASSROOM_TESTING",
  "REVIEWING",
  "REVIEW_FAILED",
  "READY_TO_DEPLOY",
  "AWAITING_DEPLOY_APPROVAL",
  "DEPLOYING",
  "PROD_VERIFYING",
  "DONE",
  "RETRY_WAIT",
  "DEGRADED_FALLBACK",
  "FROZEN",
  "CANCELLED",
  "ROLLED_BACK",
] as const;

export type JobState = (typeof JOB_STATES)[number];

/** Sous-ensemble : états dont aucune transition sortante n'est autorisée. */
export const TERMINAL_STATES: ReadonlySet<JobState> = new Set<JobState>([
  "DONE",
  "CANCELLED",
  "ROLLED_BACK",
]);

/**
 * Graphe complet des transitions valides. Lecture : depuis l'état clé,
 * on peut aller vers n'importe quel état listé. Toute autre transition
 * est refusée (validateTransition).
 *
 * Convention : CANCELLED est presque toujours accessible (humain peut
 * tuer un job à tout moment). FROZEN ne peut être atteint qu'après
 * approval/review où l'humain pourrait vouloir mettre en pause.
 */
const TRANSITIONS: Readonly<Record<JobState, readonly JobState[]>> = {
  PENDING: ["PARSED", "CANCELLED"],
  PARSED: ["PREFLIGHT_ESTIMATED", "CANCELLED"],
  PREFLIGHT_ESTIMATED: ["PLAN_READY", "CANCELLED"],
  PLAN_READY: ["AWAITING_APPROVAL", "CANCELLED"],
  AWAITING_APPROVAL: ["ROUTED", "CANCELLED", "FROZEN"],
  ROUTED: ["WORKTREE_READY", "RETRY_WAIT", "CANCELLED"],
  WORKTREE_READY: ["RUNNING", "CANCELLED"],
  // RUNNING peut soit produire un patch, soit échouer (RETRY_WAIT),
  // soit déclencher un fallback (DEGRADED_FALLBACK) si l'agent
  // primaire échoue et qu'on bascule sur un agent secondaire.
  RUNNING: [
    "PATCH_READY",
    "RETRY_WAIT",
    "DEGRADED_FALLBACK",
    "CANCELLED",
    "FROZEN",
  ],
  // S3 MVP shortcut : PATCH_READY → AWAITING_DEPLOY_APPROVAL direct,
  // sans passer par CLASSROOM_TESTING/REVIEWING/READY_TO_DEPLOY (qui
  // sont S5+ : Caméléon training + multi-IA review). Tant que ces
  // étapes intermédiaires n'ont pas de logique réelle, on les by-passe
  // pour livrer un E2E qui marche.
  // FROZEN ajouté le 2026-08-20 : un gel de patch peut échouer de façon
  // structurelle et déterministe (worktree dont l'index réel diverge de la
  // base). Sans sortie, le job restait repiqué à chaque tick de 100 ms, chaque
  // tentative relançant `git fsck --strict --full` — la même boucle rapide que
  // celle déjà fermée sur AWAITING_DEPLOY_APPROVAL. La quarantaine lui donne une
  // sortie explicite et réversible (`FROZEN → PENDING` via resumeFrozenJob).
  PATCH_READY: ["AWAITING_DEPLOY_APPROVAL", "CLASSROOM_TESTING", "CANCELLED", "FROZEN"],
  CLASSROOM_TESTING: ["REVIEWING", "REVIEW_FAILED", "CANCELLED"],
  REVIEWING: ["READY_TO_DEPLOY", "REVIEW_FAILED", "CANCELLED"],
  // Un review qui échoue peut soit retourner à ROUTED pour retry avec
  // un autre agent, soit être gelé en attente d'arbitrage humain.
  REVIEW_FAILED: ["ROUTED", "CANCELLED", "FROZEN"],
  READY_TO_DEPLOY: ["AWAITING_DEPLOY_APPROVAL", "CANCELLED"],
  // Une approval deploy ne livre rien à distance : elle ne peut que geler le
  // reçu local exact, ou annuler le job. Les états DEPLOYING/PROD_VERIFYING
  // restent réservés à une future capacité qui devra être réautorisée.
  AWAITING_DEPLOY_APPROVAL: ["CANCELLED", "FROZEN"],
  DEPLOYING: ["PROD_VERIFYING", "AWAITING_DEPLOY_APPROVAL", "ROLLED_BACK", "CANCELLED"],
  PROD_VERIFYING: ["DONE", "AWAITING_DEPLOY_APPROVAL", "ROLLED_BACK", "CANCELLED"],
  // RETRY_WAIT = backoff entre 2 tentatives. Sortie unique : ROUTED.
  RETRY_WAIT: ["ROUTED", "CANCELLED"],
  // DEGRADED_FALLBACK = agent secondaire actif. Peut produire un patch
  // ou directement rollback si la qualité est insuffisante.
  DEGRADED_FALLBACK: ["RUNNING", "PATCH_READY", "CANCELLED", "ROLLED_BACK"],
  // FROZEN = pause humaine. Reprise possible vers PENDING (full restart)
  // ou RUNNING (reprise en l'état) selon le contexte du gel.
  FROZEN: ["PENDING", "RUNNING", "CANCELLED"],
  // Terminaux.
  DONE: [],
  CANCELLED: [],
  ROLLED_BACK: [],
};

/** True si l'état est terminal (aucune transition sortante autorisée). */
export function isTerminalState(state: JobState): boolean {
  return TERMINAL_STATES.has(state);
}

/** True si la transition from → to est autorisée par le graphe. */
export function canTransition(from: JobState, to: JobState): boolean {
  return TRANSITIONS[from].includes(to);
}

/**
 * Variante stricte : lève une erreur si la transition est refusée.
 * Utilisée par appendRunEvent pour garantir au niveau code (en plus
 * du contrôle DB) qu'aucun event n'enregistre une transition illégale.
 */
export class IllegalTransitionError extends Error {
  readonly from: JobState;
  readonly to: JobState;
  constructor(from: JobState, to: JobState) {
    super(`Transition illégale ${from} → ${to}`);
    this.name = "IllegalTransitionError";
    this.from = from;
    this.to = to;
  }
}

export function assertTransition(from: JobState, to: JobState): void {
  if (!canTransition(from, to)) {
    throw new IllegalTransitionError(from, to);
  }
}

/**
 * Renvoie les états atteignables en 1 hop. Utilisé par l'UI pour
 * afficher les options de transition manuelle (override humain).
 */
export function nextStatesFor(state: JobState): readonly JobState[] {
  return TRANSITIONS[state];
}

/** True si `s` est un état valide (utilisé pour parser des inputs externes). */
export function isJobState(s: string): s is JobState {
  return (JOB_STATES as readonly string[]).includes(s);
}
