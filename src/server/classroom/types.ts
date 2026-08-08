// Types partagés pour la salle de classe Boby.
//
// Une session = un pipeline auditable :
//   extract → teachers CLI → judge CLI → filter → train_sft → train_dpo → eval
//
// Les enseignants et juges sont les connecteurs officiels déjà authentifiés
// par abonnement/OAuth. Aucun prix par token n'est nécessaire au runtime.

export type ClassroomStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

export type ClassroomPhase =
  | "extract"
  | "teachers"
  | "judge"
  | "filter"
  | "train_sft"
  | "train_dpo"
  | "eval"
  | "done";

export const CLASSROOM_PHASES: ClassroomPhase[] = [
  "extract",
  "teachers",
  "judge",
  "filter",
  "train_sft",
  "train_dpo",
  "eval",
  "done",
];

export interface ClassroomConfig {
  /** Connector ids d'abonnement utilisés comme professeurs. */
  teachers: string[];
  /** Connector ids d'abonnement utilisés comme juges indépendants. */
  judges: string[];
  /**
   * Plafond dur d'invocations CLI sur la session complète.
   * Optionnel pour relire les anciennes sessions ; le runner calcule alors le
   * minimum requis à partir du cursus au lieu de laisser les appels illimités.
   */
  maxCalls?: number;
  /**
   * Ancien champ conservé uniquement pour relire les sessions historiques.
   * Le pipeline subscription-only l'ignore et n'autorise aucune dépense API.
   */
  budgetUsd?: number;
  /** Nb max de problèmes à extraire (train + holdout). */
  nProblems: number;
  /** Snapshot config training SFT (yaml-ish JSON). */
  sftConfig?: Record<string, unknown>;
  /** Snapshot config training DPO. */
  dpoConfig?: Record<string, unknown>;
  /** Saute le training et s'arrête au dataset validé. */
  skipTraining?: boolean;
  /** Saute l'évaluation comparative. */
  skipEval?: boolean;
  /** Mode test : limite agressive du nombre de problèmes et d'appels. */
  test?: boolean;
}

export interface ClassroomRun {
  id: string;
  jobId: string | null;
  name: string;
  status: ClassroomStatus;
  phase: ClassroomPhase;
  config: ClassroomConfig;
  /** Colonne historique DB ; reste à zéro dans le mode abonnements. */
  costUsd: number;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  error: string | null;
}

export interface ClassroomProblem {
  id: string;
  runId: string;
  split: "train" | "holdout";
  source: string;
  prompt: string;
  meta: Record<string, unknown>;
  createdAt: string;
}

export interface ClassroomResponse {
  id: string;
  runId: string;
  problemId: string;
  teacher: string;
  content: string;
  latencyMs: number | null;
  /** Toujours null/0 pour les connecteurs par abonnement. */
  costUsd: number | null;
  error: string | null;
  createdAt: string;
}

export interface ClassroomJudgment {
  id: string;
  runId: string;
  problemId: string;
  responseId: string;
  judge: string;
  score: number;
  reasons: string;
  raw: Record<string, unknown>;
  createdAt: string;
}

export interface ClassroomDataset {
  id: string;
  runId: string;
  kind: "sft" | "dpo" | "holdout";
  path: string;
  nRows: number;
  sha256: string | null;
  meta: Record<string, unknown>;
  createdAt: string;
}

export interface ClassroomAdapter {
  id: string;
  runId: string;
  stage: "sft" | "dpo";
  podPath: string;
  config: Record<string, unknown>;
  status: "pending" | "running" | "done" | "failed";
  metrics: Record<string, unknown>;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export interface ClassroomEval {
  id: string;
  runId: string;
  setup: string;
  problemId: string | null;
  rating: number | null;
  beatsBaseline: boolean | null;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface ClassroomRunSummary {
  run: ClassroomRun;
  counts: {
    problems: number;
    responses: number;
    judgments: number;
    datasets: number;
    adapters: number;
    evals: number;
  };
}

export type ClassroomStreamEvent =
  | { kind: "status"; runId: string; status: ClassroomStatus; phase: ClassroomPhase }
  | { kind: "phase.start"; runId: string; phase: ClassroomPhase; ts: string }
  | { kind: "phase.end"; runId: string; phase: ClassroomPhase; ts: string; durationMs: number }
  | { kind: "log"; runId: string; level: "info" | "warn" | "error"; message: string; ts: string }
  | { kind: "cost"; runId: string; costUsd: number; ts: string }
  | { kind: "done"; runId: string; status: ClassroomStatus; ts: string };
