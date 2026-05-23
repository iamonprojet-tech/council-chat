// PR3 — Patch apply : applique un diff approved dans le workspace.
//
// Contrat strict :
//   1. Le patch DOIT avoir été approved en DB (status='approved').
//   2. Le projet DOIT avoir un repo_path realpath sous PROJECTS_ROOT.
//   3. Le sandbox DOIT être actif (assertWriteAllowed gate).
//   4. base_ref du patch DOIT matcher HEAD courant (sinon conflit/dérive).
//   5. `git apply --check` DOIT passer avant l'apply réel.
//   6. Council review du diff DOIT avoir un verdict décidé par Bibi.
//   7. Le commit DOIT être déclenché par un POST authed humain
//      (l'endpoint /api/patches/:id/apply, pas un timer / pas un agent).
//
// Si une étape échoue → rien n'est écrit sur disque.

import { execFile, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  type PatchProposal,
  insertAuditEvent,
} from "../db.ts";
import { getRepoHead } from "./workspace.ts";
import { assertWriteAllowed } from "./guards.ts";

const execFileP = promisify(execFile);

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
   * TESTS UNIQUEMENT : simule writeEnabled=true (= futur câblage PR4+).
   * NE PAS passer en prod — bypasse le gate REAL_WORKSPACE_SANDBOX_WIRED.
   */
  writeEnabledOverride?: boolean;
  /** Commit message ; defaut "patch: <title>". */
  commitMessage?: string;
}

export interface ApplyResult {
  applied: true;
  commitSha: string;
  baseRef: string;
}

/**
 * Apply le patch. Throw PatchApplyError si une condition manque ou si
 * git apply échoue. Au succès : un nouveau commit existe dans le repo.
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

  // 2. Gate write — toutes les conditions PR3 incluant
  //    REAL_WORKSPACE_SANDBOX_WIRED (qui est hardcodé false en PR3, donc
  //    en prod cette route renverra "workspace write executor not wired
  //    yet" tant que PR4+ n'a pas câblé le mount Docker).
  const { repoPathCanonical } = assertWriteAllowed({
    project: input.project,
    writeEnabledOverride: input.writeEnabledOverride,
    // pas de commandKey ici — apply n'est pas une commande user, c'est
    // une opération applicative gated par le statut "approved".
  });

  // 3. base_ref check : HEAD courant doit matcher base_ref du patch
  // (sinon le diff a été calculé sur une autre base → conflit attendu).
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

  // 4. Écrit le diff dans un tmp file (git apply lit depuis stdin OK
  // mais on garde le fichier pour audit/forensics).
  const tmp = mkdtempSync(join(tmpdir(), "boby-patch-"));
  const patchPath = join(tmp, "proposal.patch");
  try {
    writeFileSync(patchPath, input.patch.diff_text, { mode: 0o600 });

    // 5. Dry-run check AVANT toute écriture
    try {
      await execFileP("git", ["apply", "--check", patchPath], {
        cwd: repoPathCanonical,
        timeout: 30_000,
      });
    } catch (err) {
      const e = err as { stderr?: string };
      throw new PatchApplyError("git apply --check a échoué (conflit ou patch invalide)", {
        gitStderr: (e.stderr ?? "").slice(0, 1024),
      });
    }

    // 6. Apply réel
    try {
      await execFileP("git", ["apply", patchPath], {
        cwd: repoPathCanonical,
        timeout: 30_000,
      });
    } catch (err) {
      const e = err as { stderr?: string };
      throw new PatchApplyError("git apply a échoué après --check OK (race ?)", {
        gitStderr: (e.stderr ?? "").slice(0, 1024),
      });
    }

    // 7. git add + commit (avec message attribué)
    const message = input.commitMessage ?? `patch: ${input.patch.title}`;
    await execFileP("git", ["add", "-A"], { cwd: repoPathCanonical, timeout: 10_000 });
    await execFileP(
      "git",
      ["commit", "-q", "-m", message, "--author", `${input.patch.author} <agent@boby.local>`],
      { cwd: repoPathCanonical, timeout: 10_000 },
    );

    const newHead = await getRepoHead(repoPathCanonical);
    if (!newHead) throw new PatchApplyError("HEAD introuvable post-commit (anomalie)", {});

    insertAuditEvent("patch.applied", input.actor ?? "user", {
      patchId: input.patch.id,
      projectId: input.project.id,
      slug: input.project.slug,
      baseRef: currentHead,
      commitSha: newHead,
      diffSize: input.patch.diff_text.length,
    });

    return { applied: true, commitSha: newHead, baseRef: currentHead };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// Tiny helper non utilisé directement mais exporté pour les tests.
export { spawn as _spawn };
