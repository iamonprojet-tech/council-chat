// Patch apply : applique un diff approuvé via le lifecycle causal rootless.
//
// Les anciens mutateurs workspace-sandbox restent verrouillés. Le chemin
// production crée un worktree Git isolé, exécute check+apply dans deux cages
// rootless scellées, committe la branche puis la fusionne avec contrôle TOCTOU.
//
// Contrat strict :
//   1. Le patch DOIT avoir été approved en DB (status='approved').
//   2. Le projet DOIT avoir un repo_path realpath sous PROJECTS_ROOT.
//   3. base_ref du patch DOIT matcher HEAD courant (sinon conflit/dérive).
//   4. `git apply --check` (cage 1) DOIT passer avant l'apply réel (cage 2).
//   6. Council review du diff DOIT avoir un verdict décidé par Bibi.
//   7. Le commit DOIT être déclenché par un POST authed humain
//      (l'endpoint /api/patches/:id/apply, pas un timer / pas un agent).
//
// Si une étape échoue → rien n'est committé.

import {
  type PatchProposal,
  insertAuditEvent,
  getLatestCouncilVerdict,
} from "../db.ts";
import { assertProjectRepoAllowed, assertWriteAllowed } from "./guards.ts";
import { GIT_HARDENING_ARGS, getRepoHead } from "./workspace.ts";
import { scanToolOutput } from "../security/tool_output_guard.ts";
import { assertPatchVerification } from "./patch_verification.ts";
import { spawnSync } from "node:child_process";
import { hostWorktreeEnabled } from "../executor.ts";
import type { ApplyInSandboxResult } from "./workspace-sandbox.ts";
import { runInSandbox, type SandboxRunResult } from "../jobs/docker-sandbox.ts";
import {
  autoCommitWorktree,
  cleanupSandboxWorktree,
  createSandboxWorktree,
  currentSha,
  mergeSandboxWorktree,
  preflightSandboxProject,
} from "../sandbox/git_sandbox.ts";

const PATCH_APPLY_TIMEOUT_MS = 60_000;

export class PatchApplyError extends Error {
  readonly reason: string;
  readonly detail: Record<string, unknown>;
  constructor(reason: string, detail: Record<string, unknown> = {}) {
    super(`patch apply échoué: ${reason}`);
    this.name = "PatchApplyError";
    this.reason = reason;
    this.detail = detail;
  }
}

export interface ApplyInput {
  project: { id: string; repo_path: string | null; slug: string | null };
  patch: PatchProposal;
  actor?: string;
  /** Force base_ref check off (déconseillé — utile que pour tests). */
  skipBaseRefCheck?: boolean;
  /**
   * TESTS UNIQUEMENT : simule writeEnabled=true. NE BYPASSE PAS
   * l'appel au runner sandbox — utiliser `sandboxApplyRunner` pour
   * mocker le runner lui-même.
   */
  writeEnabledOverride?: boolean;
  /**
   * TESTS UNIQUEMENT : runner sandbox personnalisé (fake/mock). Doit
   * retourner un ApplyInSandboxResult.
   */
  sandboxApplyRunner?: (args: {
    repoPathCanonical: string;
    patchText: string;
    author: string;
    message: string;
  }) => Promise<ApplyInSandboxResult>;
  /** TESTS UNIQUEMENT : dépendances du lifecycle causal, jamais sérialisables par HTTP. */
  causalDeps?: Partial<{
    preflightSandboxProject: typeof preflightSandboxProject;
    createSandboxWorktree: typeof createSandboxWorktree;
    runInSandbox: typeof runInSandbox;
    autoCommitWorktree: typeof autoCommitWorktree;
    mergeSandboxWorktree: typeof mergeSandboxWorktree;
    cleanupSandboxWorktree: typeof cleanupSandboxWorktree;
    currentSha: typeof currentSha;
  }>;
  /** Commit message ; defaut "patch: <title>". */
  commitMessage?: string;
  /**
   * Override HUMAIN explicite : applique malgré un diff flaggé "dangerous" par
   * le garde anti-injection indirecte (6.A.2). Réservé aux cas légitimes (ex.
   * self-edit d'un fichier de patterns de sécurité, qui matche par nature).
   * Toujours audité avec `overridden:true`.
   */
  allowFlaggedDiff?: boolean;
  /**
   * Override HUMAIN explicite : applique malgré un dernier verdict council
   * BLOCK (6.A.3). La "double action humaine" devient un vrai gate serveur,
   * plus seulement un badge UI. Toujours audité avec `overridden:true`.
   */
  allowBlockedVerdict?: boolean;
  /**
   * Override HUMAIN explicite, seulement en mode « copie isolée sans cage » (réglage du
   * serveur) : applique un patch sans preuve de tests. Sans cage, aucune vérification
   * isolée ne peut exister ; lancer des tests écrits par un agent sur l'hôte serait pire
   * qu'appliquer un diff relu. Aucun reçu n'est créé, le patch reste « unverified ».
   */
  allowUnverified?: boolean;
}

export interface ApplyResult {
  applied: true;
  commitSha: string;
  baseRef: string;
}

function assertCageSuccess(result: SandboxRunResult, stage: "check" | "apply"): void {
  if (result.exitCode !== 0 || result.signal !== null || result.error !== null ||
      result.timedOut || result.cancelled || result.transportUnknown) {
    throw new PatchApplyError(`git apply --${stage} a échoué dans la cage rootless`, {
      exitCode: result.exitCode,
      signal: result.signal,
      timedOut: result.timedOut,
      cancelled: result.cancelled,
      transportUnknown: result.transportUnknown,
      stderrTail: result.stderr.slice(-1024),
    });
  }
}

/**
 * `git apply` sur l'hôte, dans le worktree jetable, quand il n'y a pas de cage. Mêmes
 * arguments que la cage, sans `--unsafe-paths` : Git refuse les chemins hors du worktree et
 * à travers un lien. Hooks et configuration globale neutralisés.
 */
const runPatchOnHost: typeof runInSandbox = async (opts) => {
  const env = { PATH: "/usr/bin:/bin", HOME: "/nonexistent-boby-host-apply", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" };
  const git = (args: string[], input?: string) => spawnSync("git", [...GIT_HARDENING_ARGS, ...args],
    { cwd: opts.worktreePath, env, input, encoding: "utf8", timeout: PATCH_APPLY_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 });
  const r = git([...(opts.args ?? [])], opts.stdin);
  const status = git(["status", "--porcelain"]);
  return {
    exitCode: r.status, signal: r.signal, error: r.error ?? null,
    timedOut: (r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT",
    cancelled: false, transportUnknown: false, transportUnknownKind: null,
    stdout: r.stdout ?? "", stderr: r.stderr ?? "", invocation: `host: git ${(opts.args ?? []).join(" ")}`,
    workspaceChanged: status.status === 0 ? status.stdout.trim().length > 0 : undefined,
  };
};

async function runPatchCage(
  repoPath: string,
  patchText: string,
  checkOnly: boolean,
  runner: typeof runInSandbox,
): Promise<SandboxRunResult> {
  return runner({
    worktreePath: repoPath,
    workspaceMode: "rw",
    command: "git",
    args: ["apply", ...(checkOnly ? ["--check"] : []), "--binary", "--whitespace=nowarn", "-"],
    stdin: patchText,
    profile: "saas-test",
    timeoutMs: PATCH_APPLY_TIMEOUT_MS,
    noSudo: true,
    requireRootless: true,
    user: "rootless",
  });
}

/**
 * Applique le patch dans un worktree isolé via deux cages Docker rootless.
 * Les injections `sandboxApplyRunner`/`writeEnabledOverride` conservent le
 * chemin historique exclusivement pour les tests existants.
 */
export async function applyPatchProposal(input: ApplyInput): Promise<ApplyResult> {
  const causal = {
    preflightSandboxProject,
    createSandboxWorktree,
    runInSandbox,
    autoCommitWorktree,
    mergeSandboxWorktree,
    cleanupSandboxWorktree,
    currentSha,
    ...input.causalDeps,
  };
  // 1. Vérifs métier
  if (input.patch.status !== "approved") {
    throw new PatchApplyError("patch non approved", {
      patchId: input.patch.id,
      status: input.patch.status,
    });
  }
  if (input.patch.project_id !== input.project.id) {
    throw new PatchApplyError("patch ne correspond pas au projet", {
      patchId: input.patch.id,
      patchProject: input.patch.project_id,
      project: input.project.id,
    });
  }

  // Sans cage : décidé par le serveur, jamais par la requête seule ; les deux conditions.
  const hostMode = hostWorktreeEnabled() && input.causalDeps?.runInSandbox === undefined;
  const unverifiedOverride = hostMode && input.allowUnverified === true;
  if (unverifiedOverride) {
    insertAuditEvent("security.patch_unverified_apply", input.actor ?? "user", {
      patchId: input.patch.id, projectId: input.project.id, slug: input.project.slug,
    });
  }
  const applyRunner = hostMode ? runPatchOnHost : causal.runInSandbox;
  const requireVerification = () => {
    if (unverifiedOverride) return;
    try { assertPatchVerification(input.patch); }
    catch { throw new PatchApplyError("preuve de vérification absente, périmée ou incompatible avec ce patch"); }
  };
  requireVerification();

  // 1bis. Scan anti-injection INDIRECTE du diff (6.A.2). Chaîne d'attaque
  //       fermée ici : email/issue piégé → l'agent écrit un diff malveillant
  //       → Bibi approuve un diff illisible à 500 lignes → appliqué. `git apply
  //       --check` ne valide QUE le format, jamais le contenu. On scanne le
  //       diff AVANT toute interaction sandbox. Sur "dangerous" → blocage, sauf
  //       override humain explicite (audité). Toujours audité si flaggé.
  const diffScan = scanToolOutput(input.patch.diff_text);
  if (diffScan.flagged) {
    const overridden = diffScan.dangerous && input.allowFlaggedDiff === true;
    insertAuditEvent("security.patch_diff_flagged", input.actor ?? "user", {
      patchId: input.patch.id,
      projectId: input.project.id,
      slug: input.project.slug,
      verdict: diffScan.verdict,
      asi01Level: diffScan.asi01Level,
      asi01Hits: diffScan.asi01Hits,
      injectionScore: diffScan.injectionScore,
      injectionCategories: [...new Set(diffScan.injectionHits.map((h) => h.category))],
      reasons: diffScan.reasons,
      overridden,
    });
    if (diffScan.dangerous && input.allowFlaggedDiff !== true) {
      throw new PatchApplyError("diff bloqué: motif d'injection indirecte détecté", {
        patchId: input.patch.id,
        verdict: diffScan.verdict,
        asi01Hits: diffScan.asi01Hits,
        injectionCategories: [...new Set(diffScan.injectionHits.map((h) => h.category))],
        reasons: diffScan.reasons,
        hint:
          "Revue humaine requise. Si le diff est légitime (ex. édition d'un fichier " +
          "de patterns de sécurité), ré-appliquer avec allowFlaggedDiff=true.",
      });
    }
  }

  // 1ter. Enforcement serveur du verdict council BLOCK (6.A.3). Jusqu'ici la
  //        "double action humaine" ne reposait QUE sur l'UI (badge) : un patch
  //        dont le council a rendu BLOCK pouvait quand même être appliqué via un
  //        POST direct. On lit le dernier verdict TERMINÉ pour ce patch et on
  //        refuse l'apply si BLOCK, sauf override humain explicite (audité).
  //        Pas de verdict (review jamais lancée) → on n'impose rien ici.
  const lastVerdict = getLatestCouncilVerdict(input.patch.id);
  if (lastVerdict?.verdict === "BLOCK") {
    const overridden = input.allowBlockedVerdict === true;
    insertAuditEvent("security.apply_blocked_verdict", input.actor ?? "user", {
      patchId: input.patch.id,
      projectId: input.project.id,
      slug: input.project.slug,
      sessionId: lastVerdict.sessionId,
      verdict: lastVerdict.verdict,
      votes: lastVerdict.votes,
      overridden,
    });
    if (!overridden) {
      throw new PatchApplyError("apply refusé: dernier verdict council = BLOCK", {
        patchId: input.patch.id,
        sessionId: lastVerdict.sessionId,
        votes: lastVerdict.votes,
        hint:
          "Le council a bloqué ce diff. Relancer une review propre, ou forcer " +
          "via allowBlockedVerdict=true (override humain explicite + audité).",
      });
    }
  }

  const legacyTestPath = input.sandboxApplyRunner !== undefined ||
    input.writeEnabledOverride !== undefined;
  let repoPathCanonical: string;
  if (legacyTestPath) {
    repoPathCanonical = assertWriteAllowed({
      project: input.project,
      writeEnabledOverride: input.writeEnabledOverride,
    }).repoPathCanonical;
  } else {
    repoPathCanonical = assertProjectRepoAllowed(input.project).repoPathCanonical;
    try {
      causal.preflightSandboxProject(repoPathCanonical);
    } catch (error) {
      throw new PatchApplyError("préflight Git du projet refusé", {
        error: String(error),
      });
    }
  }

  // HEAD hôte : lecture seule + gate de dérive avant toute cage.
  const currentHead = await getRepoHead(repoPathCanonical);
  if (!currentHead) {
    throw new PatchApplyError("repo sans HEAD", {});
  }
  if (!input.skipBaseRefCheck && input.patch.base_ref && input.patch.base_ref !== currentHead) {
    throw new PatchApplyError("base_ref mismatch (repo a divergé depuis la création du patch)", {
      patchBaseRef: input.patch.base_ref,
      currentHead,
    });
  }

  const author = input.patch.author || "agent";
  const message = input.commitMessage ?? `patch: ${input.patch.title}`;
  let commitSha: string;
  let runnerLabel = "docker-rootless";

  if (legacyTestPath) {
    const runner = input.sandboxApplyRunner!;
    requireVerification();
    const result = await runner({
      repoPathCanonical,
      patchText: input.patch.diff_text,
      author,
      message,
    });
    if (!result.ok || !result.commitSha) {
      throw new PatchApplyError("apply sandbox a échoué", {
        steps: result.steps.map((s) => ({
          name: s.name,
          exitCode: s.result.exitCode,
          timedOut: s.result.timedOut,
          stderrTail: s.result.stderr.slice(-512),
        })),
      });
    }
    commitSha = result.commitSha;
  } else {
    let branch: ReturnType<typeof createSandboxWorktree>;
    try {
      branch = causal.createSandboxWorktree(
        repoPathCanonical,
        `patch-${input.patch.id}`,
        currentHead,
      );
    } catch (error) {
      throw new PatchApplyError("création du worktree sandbox refusée", {
        error: String(error),
      });
    }
    let cleanupExpectedSha = branch.baseSha;
    let merged = false;
    try {
      const check = await runPatchCage(
        branch.worktreePath, input.patch.diff_text, true, applyRunner,
      );
      assertCageSuccess(check, "check");
      if (check.workspaceChanged === true) {
        throw new PatchApplyError("git apply --check a modifié le workspace scellé");
      }

      const applied = await runPatchCage(
        branch.worktreePath, input.patch.diff_text, false, applyRunner,
      );
      assertCageSuccess(applied, "apply");
      if (applied.workspaceChanged !== true) {
        throw new PatchApplyError("git apply n'a produit aucune modification prouvée");
      }

      const sandboxCommitSha = causal.autoCommitWorktree(branch, message);
      if (!sandboxCommitSha) {
        throw new PatchApplyError("aucun commit sandbox produit après apply");
      }
      cleanupExpectedSha = sandboxCommitSha;
      requireVerification();
      const merge = causal.mergeSandboxWorktree(repoPathCanonical, branch, {
        expectedHeadSha: sandboxCommitSha,
        message: `merge: ${message}`,
      });
      if (!merge.merged) {
        throw new PatchApplyError("fusion du patch sandbox refusée", { error: merge.error });
      }
      merged = true;
      commitSha = causal.currentSha(repoPathCanonical);
      runnerLabel = hostMode ? "host-worktree" : "causal-rootless-worktree";
      if (merge.error) {
        insertAuditEvent("patch.sandbox_cleanup_warning", input.actor ?? "user", {
          patchId: input.patch.id,
          projectId: input.project.id,
          error: merge.error,
        });
      }
    } catch (error) {
      if (!merged) {
        const cleanup = causal.cleanupSandboxWorktree(
          repoPathCanonical, branch, cleanupExpectedSha,
        );
        if (!cleanup.cleaned) {
          throw new PatchApplyError("apply échoué et nettoyage sandbox non prouvé", {
            cause: String(error),
            cleanupError: cleanup.error,
          });
        }
      }
      if (error instanceof PatchApplyError) throw error;
      throw new PatchApplyError("apply causal rootless a échoué", {
        error: String(error),
      });
    }
  }

  insertAuditEvent("patch.applied", input.actor ?? "user", {
    patchId: input.patch.id,
    projectId: input.project.id,
    slug: input.project.slug,
    baseRef: currentHead,
    commitSha,
    diffSize: input.patch.diff_text.length,
    runner: runnerLabel,
  });

  return { applied: true, commitSha, baseRef: currentHead };
}
