// Types partagés pour la classroom (run de distillation boby-code).
//
// Une "classroom run" = un pipeline complet :
//   extract → teachers → judge → filter → train_sft → train_dpo → eval
//
// Côté DB : `classroom_runs` porte l'état haut niveau ; les tables filles
// (`classroom_problems`, `classroom_responses`, ...) stockent les artefacts
// de chaque phase. Pas de table dédiée pour l'audit : la chaîne de hash est
// portée par le job parent (table `jobs` + `job_events`) référencée par
// `classroom_runs.job_id`.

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
  /** Connector ids utilisés comme profs (envoient des réponses). */
  teachers: string[];
  /** Connector ids utilisés comme juges (notent les réponses). */
  judges: string[];
  /** Plafond budget USD (somme estimée des appels teachers + judges). */
  budgetUsd: number;
  /** Nb max de problèmes à extraire (train + holdout). */
  nProblems: number;
  /** Snapshot config training SFT (yaml-ish JSON). */
  sftConfig?: Record<string, unknown>;
  /** Snapshot config training DPO. */
  dpoConfig?: Record<string, unknown>;
  /** Si défini, on saute le training et on s'arrête au filtrage (mode dataset-only). */
  skipTraining?: boolean;
  /** Si défini, on saute l'éval comparatif (mode dataset+train uniquement). */
  skipEval?: boolean;
  /** Mode test : limite agressive du nb de problèmes + budget. */
  test?: boolean;
}

export interface ClassroomRun {
  id: string;
  jobId: string | null;
  name: string;
  status: ClassroomStatus;
  phase: ClassroomPhase;
  config: ClassroomConfig;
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
  source: string; // git_commit|task|eval|doc|test
  prompt: string; // JSON ChatML messages array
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
  setup: string; // qwen-base|qwen-sft|qwen-sft-dpo|claude-opus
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

/** Payload envoyé sur le canal WebSocket de stream pour un run. */
export type ClassroomStreamEvent =
  | { kind: "status"; runId: string; status: ClassroomStatus; phase: ClassroomPhase }
  | { kind: "phase.start"; runId: string; phase: ClassroomPhase; ts: string }
  | { kind: "phase.end"; runId: string; phase: ClassroomPhase; ts: string; durationMs: number }
  | { kind: "log"; runId: string; level: "info" | "warn" | "error"; message: string; ts: string }
  | { kind: "cost"; runId: string; costUsd: number; ts: string }
  | { kind: "done"; runId: string; status: ClassroomStatus; ts: string };
