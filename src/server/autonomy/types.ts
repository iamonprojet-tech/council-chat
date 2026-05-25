// PR-ROCKET v0.95.0 — Types pour le daemon d'autonomie.
//
// Les scanners (health/logs/prs) émettent des Signal[]. Le daemon les
// agrège, dédup via rate-limit, et propose des workflows pending_approval.

export type SignalKind =
  | "connector_down"        // health scanner : 1+ connectors down sur la durée
  | "error_pattern_burst"   // logs scanner : motif d'erreur récurrent
  | "pr_check_failure"      // pr scanner : PR ouverte avec checks en échec
  | "manual";               // déclenché via endpoint debug

export type SignalSeverity = "low" | "medium" | "high";

export interface SuggestedStep {
  /** index 1-based. */
  step: number;
  tool_id: string;
  args: Record<string, unknown>;
  depends_on: number[];
}

export interface SuggestedWorkflow {
  goal: string;
  summary: string;
  steps: SuggestedStep[];
}

export interface Signal {
  kind: SignalKind;
  severity: SignalSeverity;
  /** Une phrase factuelle pour audit + notif Telegram. */
  summary: string;
  /** Clé de dédup pour rate-limit (1 notif / kind / heure). */
  dedupKey: string;
  /** Workflow à proposer en pending_approval. Tous les tool_id doivent exister dans tools_registry. */
  suggested_workflow: SuggestedWorkflow;
}

export interface CycleReport {
  startedAt: string;
  durationMs: number;
  signals: Signal[];
  proposedWorkflowIds: string[];
  errors: { scanner: string; error: string }[];
}

export interface DaemonStatus {
  enabled: boolean;
  intervalSeconds: number;
  lastCycle: CycleReport | null;
  totalCycles: number;
  totalSignals: number;
  totalProposed: number;
}
