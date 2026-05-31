// PR3 + PR5 — Patch apply : applique un diff approved dans le workspace.
//
// PR3 livrait un git apply host gated par REAL_WORKSPACE_SANDBOX_WIRED.
// PR5 remplace par git apply DANS le container Docker rootless. Aucun
// git op sur le host. Si writeEnabled=false → 403.
//
// Contrat strict :
//   1. Le patch DOIT avoir été approved en DB (status='approved').
//   2. Le projet DOIT avoir un repo_path realpath sous PROJECTS_ROOT.
//   3. Le sandbox DOIT être ready (writeEnabled=true).
//   4. base_ref du patch DOIT matcher HEAD courant (sinon conflit/dérive).
//   5. `git apply --check` (dans container) DOIT passer avant l'apply réel.
//   6. Council review du diff DOIT avoir un verdict décidé par Bibi.
//   7. Le commit DOIT être déclenché par un POST authed humain
//      (l'endpoint /api/patches/:id/apply, pas un timer / pas un agent).
//
// Si une étape échoue → rien n'est committé.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  type PatchProposal,
  insertAuditEvent,
  getLatestCouncilVerdict,
} from "../db.ts";
import { assertWriteAllowed } from "./guards.ts";
import { getRepoHead } from "./workspace.ts";
import { scanToolOutput } from "../security/tool_output_guard.ts";
import {
  applyPatchInSandbox,
  type ApplyInSandboxResult,
} from "./workspace-sandbox.ts";

const execFileP = promisify(execFile);
void execFileP; // garde l'import pour le typing — plus de git host op.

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
}

export interface ApplyResult {
  applied: true;
  commitSha: string;
  baseRef: string;
}

/**
 * Apply le patch dans le container Docker rootless. Throw PatchApplyError
 * si une condition manque ou si git apply échoue. Au succès : un nouveau
 * commit existe dans le repo (et seulement dans le repo — aucun fichier
 * extérieur n'est touché).
 */
export async function applyPatchProposal(input: ApplyInput): Promise<ApplyResult> {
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

  // 2. Gate write — toutes les conditions PR3+PR5 (sandbox ready inclus).
  //    En prod sans Docker rootless, ce check throw WriteRefusedError
  //    AVANT toute interaction filesystem.
  const { repoPathCanonical } = assertWriteAllowed({
    project: input.project,
    writeEnabledOverride: input.writeEnabledOverride,
  });

  // 3. base_ref check : HEAD courant doit matcher base_ref du patch.
  //    On lit HEAD via `git rev-parse` HOST (lecture seule, autorisée
  //    car le repo est sur le host fs). Pas de write.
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

  // 4. Apply DANS le container.
  const runner = input.sandboxApplyRunner ?? applyPatchInSandbox;
  const author = input.patch.author || "agent";
  const message = input.commitMessage ?? `patch: ${input.patch.title}`;
  const result = await runner({
    repoPathCanonical,
    patchText: input.patch.diff_text,
    author,
    message,
  });

  if (!result.ok || !result.commitSha) {
    // On remonte le détail des steps pour debug (--check, apply, etc.).
    throw new PatchApplyError("apply sandbox a échoué", {
      steps: result.steps.map((s) => ({
        name: s.name,
        exitCode: s.result.exitCode,
        timedOut: s.result.timedOut,
        stderrTail: s.result.stderr.slice(-512),
      })),
    });
  }

  insertAuditEvent("patch.applied", input.actor ?? "user", {
    patchId: input.patch.id,
    projectId: input.project.id,
    slug: input.project.slug,
    baseRef: currentHead,
    commitSha: result.commitSha,
    diffSize: input.patch.diff_text.length,
    runner: "docker-rootless",
  });

  return { applied: true, commitSha: result.commitSha, baseRef: currentHead };
}
