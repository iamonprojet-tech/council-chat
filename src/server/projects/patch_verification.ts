import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import {
  db, createPatchProposal, getPatchProposal, insertAuditEvent,
  beginAuditJsonlBuffering, flushAuditJsonlBuffer, discardAuditJsonlBuffer,
  type PatchProposal,
} from "../db.ts";
import { assertAuthenticVerifyResult, type VerifyResult } from "../engine/verify_step.ts";
import { collectTrustedWorkspaceDiff } from "../jobs/deploy.ts";
import { workspaceContentIdentity } from "./workspace_identity.ts";

db.exec(`CREATE TABLE IF NOT EXISTS patch_verification_receipts (
  patch_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, base_ref TEXT NOT NULL,
  diff_sha256 TEXT NOT NULL, input_sha256 TEXT NOT NULL, command TEXT NOT NULL,
  engine_run_id TEXT NOT NULL, created_at TEXT NOT NULL, schema_version INTEGER NOT NULL CHECK(schema_version=1)
);
CREATE TRIGGER IF NOT EXISTS patch_verification_no_update BEFORE UPDATE ON patch_verification_receipts
BEGIN SELECT RAISE(ABORT, 'patch verification immutable'); END;
CREATE TRIGGER IF NOT EXISTS patch_verification_no_delete BEFORE DELETE ON patch_verification_receipts
BEGIN SELECT RAISE(ABORT, 'patch verification immutable'); END;`);

db.exec(`CREATE TABLE IF NOT EXISTS editor_verified_proposals (
  source_patch_id TEXT PRIMARY KEY, verified_patch_id TEXT NOT NULL UNIQUE,
  source_diff_sha256 TEXT NOT NULL, summary TEXT NOT NULL, created_at TEXT NOT NULL
);`);

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
interface Receipt {
  patch_id: string; project_id: string; base_ref: string; diff_sha256: string;
  input_sha256: string; command: string; engine_run_id: string; created_at: string; schema_version: number;
}

/** Only a live server-observed sandbox result can create a durable receipt. */
export function createVerifiedPatchProposal(input: {
  proposal: Parameters<typeof createPatchProposal>[0]; workspacePath: string;
  engineRunId: string; result: VerifyResult;
  /** Server-only link to an unchanged manual proposal; never a client verdict. */
  editorSource?: { id: string; diffSha256: string };
}): PatchProposal {
  const { proposal, result } = input;
  assertAuthenticVerifyResult(result);
  if (!result.ran || !result.ok || !result.isolated || result.exitCode !== 0 || result.signal !== null ||
      result.timedOut || result.stdoutTruncated || result.stderrTruncated || !result.command ||
      !result.contentIdentity || !/^[a-f0-9]{64}$/.test(result.contentIdentity) ||
      !proposal.baseRef || !/^[a-f0-9]{40,64}$/.test(proposal.baseRef) ||
      !input.engineRunId || result.cwd !== realpathSync(input.workspacePath)) {
    throw new Error("preuve de vérification : résultat réel, isolé et complet requis");
  }
  // The observed private input must still be the delivered workspace. Git uses
  // its existing trusted, bounded snapshot collector, never a client manifest.
  const before = workspaceContentIdentity(input.workspacePath);
  const diff = collectTrustedWorkspaceDiff(input.workspacePath, proposal.baseRef);
  const after = workspaceContentIdentity(input.workspacePath);
  if (before !== result.contentIdentity || after !== before || diff !== proposal.diffText) {
    throw new Error("preuve de vérification : contenu ou diff modifié depuis les tests");
  }
  beginAuditJsonlBuffering();
  let committed = false;
  try {
    db.exec("BEGIN IMMEDIATE");
    let editor: { conversation_id: string | null } | undefined;
    if (input.editorSource) {
      const source = getPatchProposal(input.editorSource.id);
      editor = db.prepare("SELECT conversation_id FROM project_editor_proposals WHERE patch_id=? AND snapshot_sha256=?")
        .get(input.editorSource.id, input.editorSource.diffSha256) as typeof editor;
      if (!source || !editor || source.status !== "pending" || source.verification !== "unverified" ||
          source.project_id !== proposal.projectId || source.base_ref !== proposal.baseRef ||
          sha(source.diff_text) !== input.editorSource.diffSha256 ||
          db.prepare("SELECT 1 FROM editor_verified_proposals WHERE source_patch_id=?").get(source.id)) {
        throw new Error("proposition de l’éditeur modifiée, déjà vérifiée ou refusée");
      }
    }
    const patch = createPatchProposal({ ...proposal, verification: "verified" });
    db.prepare(`INSERT INTO patch_verification_receipts
      (patch_id,project_id,base_ref,diff_sha256,input_sha256,command,engine_run_id,created_at,schema_version)
      VALUES (?,?,?,?,?,?,?,?,1)`).run(patch.id, patch.project_id, proposal.baseRef,
      sha(patch.diff_text), result.contentIdentity, result.command, input.engineRunId, new Date().toISOString());
    if (input.editorSource && editor) {
      db.prepare("INSERT INTO editor_verified_proposals VALUES (?,?,?,?,?)").run(
        input.editorSource.id, patch.id, input.editorSource.diffSha256, result.summary, new Date().toISOString());
      db.prepare("INSERT INTO project_editor_proposals VALUES (?,?,?)").run(patch.id, editor.conversation_id, sha(patch.diff_text));
      insertAuditEvent("editor.proposal.verified", "user", { sourcePatchId: input.editorSource.id, patchId: patch.id, applied: false });
    }
    insertAuditEvent("patch.verification.recorded", "engine.verifier", {
      patchId: patch.id, projectId: patch.project_id, baseRef: proposal.baseRef,
      diffSha256: sha(patch.diff_text), inputSha256: result.contentIdentity, engineRunId: input.engineRunId,
    });
    db.exec("COMMIT"); committed = true;
    flushAuditJsonlBuffer();
    return patch;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  } finally { if (!committed) discardAuditJsonlBuffer(); }
}

/** Reload authoritative state; a UI badge or a caller-supplied object is insufficient. */
export function assertPatchVerification(patch: PatchProposal): void {
  const current = getPatchProposal(patch.id);
  const proof = db.prepare("SELECT * FROM patch_verification_receipts WHERE patch_id=?").get(patch.id) as Receipt | undefined;
  if (!current || current.status !== "approved" || current.verification !== "verified" || !proof ||
      proof.schema_version !== 1 || !/^[a-f0-9]{64}$/.test(proof.input_sha256) ||
      !proof.command || !proof.engine_run_id || !proof.created_at ||
      current.project_id !== patch.project_id || current.diff_text !== patch.diff_text || current.base_ref !== patch.base_ref ||
      proof.project_id !== current.project_id || proof.base_ref !== current.base_ref ||
      !/^[a-f0-9]{40,64}$/.test(proof.base_ref) || proof.diff_sha256 !== sha(current.diff_text)) {
    throw new Error("preuve de vérification absente, périmée ou incompatible avec ce patch");
  }
}
