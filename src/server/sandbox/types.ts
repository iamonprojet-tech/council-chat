// Types du Pre-execution sandbox — Phase 2.1 (diamant Gemini).
//
// Principe : avant que Bibi n'approuve un work order, boby l'exécute
// dans une BRANCHE GIT ÉPHÉMÈRE du projet allowlisté, mesure le résultat
// réel (diff, tests, lint), et présente une preview FACTUELLE plutôt
// qu'une promesse textuelle.
//
// Workflow :
//   1. WO généré par le council
//   2. Sandbox runner crée la branche éphémère "sandbox/<woId>-<ts>"
//   3. Executor existant tourne sur cette branche
//   4. Sandbox capture : diff git, status tests, exit code, durée
//   5. Bibi voit le résultat RÉEL, approuve ou non
//   6. Si approve → merge la branche dans la branche réelle
//   7. Si refuse → suppression de la branche, aucun impact

/** Configuration d'un run sandbox. */
export interface SandboxConfig {
  /** ID du work order (utilisé pour nommer la branche). */
  workOrderId: string;
  /** Chemin absolu du projet (doit être dans l'allowlist executor). */
  projectPath: string;
  /** Branche de base depuis laquelle dériver. Défaut : HEAD courant. */
  baseRef?: string;
  /**
   * Commande de tests à lancer après l'exécution du WO. Si null, on
   * skip et `testStatus` reste `not-run`.
   * Ex : "npm test", "pnpm test", "pytest", etc.
   */
  testCommand?: string | null;
  /** Timeout en ms pour le test. Défaut : 5 min. */
  testTimeoutMs?: number;
}

/** Snapshot d'une branche éphémère créée pour le sandbox. */
export interface SandboxBranch {
  /** Nom de la branche éphémère (ex: "sandbox/wo-abc-1779000000000"). */
  name: string;
  /** Hash du commit de base (avant exécution). */
  baseSha: string;
  /** Hash du commit final (après exécution). null si aucun commit. */
  headSha: string | null;
  /** Timestamp de création. */
  createdAt: string;
}

/** Résultat d'un test command. */
export type SandboxTestStatus =
  | "not-run"   // pas de test command configuré
  | "pass"      // tests verts
  | "fail"      // tests rouges
  | "timeout"   // dépassement timeoutMs
  | "error";    // commande introuvable / crash

/** Résultat complet d'un run sandbox. */
export interface SandboxResult {
  workOrderId: string;
  /** La branche éphémère créée. */
  branch: SandboxBranch;
  /** Le run a-t-il terminé sans crash ? */
  ok: boolean;
  /** Erreur fatale (avant ou pendant exécution). */
  error?: string;
  /** Durée totale en ms. */
  durationMs: number;
  /** Diff git unifié (avant→après). Tronqué si très long. */
  diff: string;
  /** Lignes ajoutées / supprimées. */
  diffStats: { additions: number; deletions: number; filesChanged: number };
  /** Statut des tests si configurés. */
  testStatus: SandboxTestStatus;
  /** Output des tests (stdout + stderr, tronqué). */
  testOutput: string;
  /** Code de sortie du test. */
  testExitCode: number | null;
  /**
   * Verdict synthétique pour l'UI : "preview-ready" si tout est OK
   * pour qu'un humain juge ; "broken" si la sandbox a foiré (crash,
   * tests pétés). Distincts du verdict ApprovalDecision qui reste
   * à l'humain.
   */
  preview: "preview-ready" | "broken";
  createdAt: string;
  finishedAt: string;
}

/** Verdict humain final (après lecture du preview). */
export type ApprovalDecision =
  | "approve-and-merge"   // merge la branche éphémère vers main locale
  | "reject-and-cleanup"  // supprime la branche, aucun impact
  | "investigate";        // garde la branche pour investigation manuelle
