import { createHash, randomUUID } from "node:crypto";
import { realpathSync, rmSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { db, getPatchProposal, type PatchProposal } from "../db.ts";
import { ensureEngineWorkspace } from "../engine/workspace_context.ts";
import { runWorkspaceVerify } from "../engine/verify_step.ts";
import { runInSandbox } from "../jobs/docker-sandbox.ts";
import { collectTrustedWorkspaceDiff } from "../jobs/deploy.ts";
import { createVerifiedPatchProposal } from "../projects/patch_verification.ts";
import { PROJECTS_ROOT, runWorkspaceBootstrapGit } from "../projects/workspace.ts";

import { log } from "../logger.ts";

const active = new Set<string>();
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
export class EditorVerificationError extends Error { readonly statusCode = 409; }

/** Verify a disposable clone. Only the later authenticated human apply mutates the target. */
export async function verifyEditorProposal(projectId: string, id: string, target: () => string) {
  const source = getPatchProposal(id);
  const snapshot = db.prepare("SELECT snapshot_sha256 FROM project_editor_proposals WHERE patch_id=?").get(id) as {snapshot_sha256:string} | undefined;
  if (!source || source.project_id !== projectId || !snapshot || snapshot.snapshot_sha256 !== sha(source.diff_text) ||
      source.status !== "pending" || source.verification !== "unverified") {
    throw new EditorVerificationError("Proposition absente, modifiée ou déjà décidée.");
  }
  const previous = db.prepare("SELECT verified_patch_id,source_diff_sha256,summary FROM editor_verified_proposals WHERE source_patch_id=?").get(id) as {verified_patch_id:string;source_diff_sha256:string;summary:string} | undefined;
  if (previous) {
    const patch = getPatchProposal(previous.verified_patch_id);
    if (!patch || previous.source_diff_sha256 !== sha(source.diff_text)) throw new EditorVerificationError("Lien de vérification incompatible.");
    return { patch, source_patch_id: id, applied: false, verification: { summary: previous.summary }, reused: true };
  }
  if (active.has(projectId)) throw new EditorVerificationError("Une vérification est déjà en cours pour ce projet.");
  active.add(projectId);
  const runId = "editor-" + randomUUID();
  const owned = resolve(PROJECTS_ROOT, ".engine-runs", runId);
  let workspace: string | undefined;
  try {
    const root = target();
    const clone = await ensureEngineWorkspace({ projectId, goal: source.title, runId });
    workspace = clone.repoPath;
    if (clone.targetRepoPath !== root || clone.baseRef !== source.base_ref || realpathSync(workspace) !== resolve(owned, "repo")) {
      throw new EditorVerificationError("Le dépôt a changé depuis la proposition.");
    }
    const applied = await runInSandbox({ worktreePath: workspace, workspaceMode: "rw", command: "git",
      args: ["apply", "--binary", "--whitespace=nowarn", "-"], stdin: source.diff_text,
      profile: "saas-test", timeoutMs: 60_000, noSudo: true, requireRootless: true, user: "rootless" });
    if (applied.exitCode !== 0 || applied.signal !== null || applied.error !== null || applied.timedOut || applied.cancelled || applied.transportUnknown) {
      throw new EditorVerificationError("La proposition ne peut pas être préparée dans l’espace de test.");
    }
    const result = await runWorkspaceVerify(workspace);
    if (!result.ran || !result.ok || !result.isolated) throw new EditorVerificationError(
      !result.ran ? "Aucune commande de test, build ou lint détectée. Proposition non vérifiée." : "Vérification échouée : " + result.summary);
    const currentRoot = target();
    const { stdout } = await runWorkspaceBootstrapGit(currentRoot, ["rev-parse", "HEAD"]);
    if (currentRoot !== root || stdout.trim() !== source.base_ref) throw new EditorVerificationError("Le dépôt a changé pendant les tests.");
    const patch: PatchProposal = createVerifiedPatchProposal({
      proposal: { projectId, title: source.title + " — vérifiée", baseRef: source.base_ref, author: "user", diffText: collectTrustedWorkspaceDiff(workspace, source.base_ref!) },
      workspacePath: workspace, engineRunId: runId, result, editorSource: { id, diffSha256: sha(source.diff_text) },
    });
    return { patch, source_patch_id: id, applied: false, verification: { summary: result.summary, command: result.command }, reused: false };
  } finally {
    active.delete(projectId);
    // Only the fresh random run owned here is eligible; never remove a caller path.
    try {
      if (workspace && dirname(workspace) === owned && realpathSync(owned) === owned) rmSync(owned, { recursive: true, force: true });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") log("error", { code: "editor.verification.cleanup_failed", run_id: runId, error_code: code });
    }
  }
}
