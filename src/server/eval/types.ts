// Types du harness d'évaluation boby v0.3.
// Mesure : taux PASS, latence, coût (tokens), régressions, taille diff.
// Voir docs/COUNCIL_STRATEGY_v0.3.md §6.

export type RiskLevel = "low" | "medium" | "high";
export type ExecutorId = "claude-code" | "codex" | "gemini" | "mock";

/** Un benchmark = une tâche reproductible avec critères d'acceptation. */
export interface Benchmark {
  id: string;
  name: string;
  description: string;
  category: "trivial" | "refactor" | "bugfix" | "feature" | "doc" | "test";
  risk: RiskLevel;
  /** Prompt principal envoyé au connecteur. */
  prompt: string;
  /** Critères évalués automatiquement après exécution. */
  expectations: BenchmarkExpectation[];
  /** Timeout par défaut (ms). */
  timeoutMs?: number;
}

export interface BenchmarkExpectation {
  /** Nom du critère, affiché dans le rapport. */
  name: string;
  /**
   * Vérifie le résultat. Retourne true si le critère est rempli.
   * Reçoit la sortie textuelle complète du connecteur.
   */
  check: (output: string) => boolean;
}

/** Résultat brut d'un run d'un benchmark sur un connecteur. */
export interface BenchmarkRunResult {
  benchmarkId: string;
  benchmarkName: string;
  executor: ExecutorId;
  /** Tous les critères PASS ? */
  pass: boolean;
  /** Détail critère par critère. */
  criteria: { name: string; pass: boolean }[];
  /** Latence end-to-end (ms). */
  latencyMs: number;
  /** Caractères de réponse — proxy de coût en l'absence de comptage tokens. */
  responseChars: number;
  /** Erreur éventuelle (timeout, crash connecteur). */
  error?: string;
  startedAt: string;
  finishedAt: string;
}

/** Suite complète : N benchmarks × M connecteurs. */
export interface EvalSuiteResult {
  suiteId: string;
  startedAt: string;
  finishedAt: string;
  totalRuns: number;
  passCount: number;
  failCount: number;
  errorCount: number;
  /** Taux PASS = passCount / (totalRuns - errorCount). */
  passRate: number;
  /** Latence médiane (ms). */
  latencyMedianMs: number;
  /** Total caractères (proxy coût). */
  totalResponseChars: number;
  runs: BenchmarkRunResult[];
  /** Agrégation par exécuteur. */
  byExecutor: Record<ExecutorId, ExecutorAggregate>;
}

export interface ExecutorAggregate {
  executor: ExecutorId;
  runs: number;
  pass: number;
  fail: number;
  errors: number;
  passRate: number;
  latencyMedianMs: number;
  totalResponseChars: number;
}
