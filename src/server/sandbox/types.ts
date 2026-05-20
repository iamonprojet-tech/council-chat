// Types du Pre-execution sandbox — Phase 2.1 (diamant Gemini).
//
// Workflow :
//   1. WO généré par le council
//   2. Sandbox runner crée un WORKTREE isolé dans data/sandboxes/<woId>/
//      (le worktree principal de Bibi reste INTACT)
//   3. Executor existant tourne dans le worktree
//   4. Sandbox auto-commit toutes les modifs (incluant untracked) puis
//      capture diff/stats/tests
//   5. Bibi voit le résultat RÉEL, approuve ou non
//   6. Si approve → merge --no-ff vers la branche d'origine dans le
//      worktree PRINCIPAL, puis suppression du worktree sandbox
//   7. Si refuse → suppression du worktree, aucun impact

/** Configuration d'un run sandbox. */
export interface SandboxConfig {
  /** ID du work order (utilisé pour nommer la branche/worktree). */
  workOrderId: string;
  /** Chemin absolu du projet (doit être dans l'allowlist executor). */
  projectPath: string;
  /**
   * Branche de base depuis laquelle dériver. Défaut : HEAD du projet
   * principal au moment de la création du worktree.
   * IMPORTANT : assainie avant passage à git (refus si commence par "-").
   */
  baseRef?: string;
  /** Commande de tests à lancer après l'exécution du WO. */
  testCommand?: string | null;
  /** Timeout en ms pour le test. Défaut : 5 min. */
  testTimeoutMs?: number;
}

/**
 * Snapshot d'une branche éphémère + worktree créés pour le sandbox.
 * Le worktreePath est obligatoire — c'est là que l'agent doit travailler.
 */
export interface SandboxBranch {
  /** Nom de la branche éphémère (ex: "sandbox/wo-abc-1779000000000"). */
  name: string;
  /** Chemin absolu du worktree isolé (data/sandboxes/<woId>/). */
  worktreePath: string;
  /** Hash du commit de base (avant exécution). */
  baseSha: string;
  /** Hash du commit final (après auto-commit + exécution). */
  headSha: string | null;
  /** Branche d'origine dans le projet principal (pour merge éventuel). */
  originalBranch: string;
  createdAt: string;
}

/** Résultat d'un test command. */
export type SandboxTestStatus =
  | "not-run"
  | "pass"
  | "fail"
  | "timeout"
  | "error";

/** Résultat complet d'un run sandbox. */
export interface SandboxResult {
  workOrderId: string;
  branch: SandboxBranch;
  ok: boolean;
  error?: string;
  durationMs: number;
  /** Diff git unifié (avant→après). Tronqué si très long. */
  diff: string;
  diffStats: { additions: number; deletions: number; filesChanged: number };
  /** Statut des tests si configurés. */
  testStatus: SandboxTestStatus;
  testOutput: string;
  testExitCode: number | null;
  /**
   * "preview-ready" si tout est OK pour qu'un humain juge ;
   * "broken" si la sandbox a foiré (crash, tests pétés).
   */
  preview: "preview-ready" | "broken";
  createdAt: string;
  finishedAt: string;
}

/** Verdict humain final (après lecture du preview). */
export type ApprovalDecision =
  | "approve-and-merge"
  | "reject-and-cleanup"
  | "investigate";
