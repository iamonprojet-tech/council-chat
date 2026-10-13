import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { after, test } from "node:test";

const root = mkdtempSync(join(tmpdir(), "boby-patch-admission-"));
Object.assign(process.env, {
  BOBY_DB_PATH: join(root, "state.sqlite"), BOBY_PROJECTS_ROOT: join(root, "projects"),
  BOBY_DATA_ROOT: root, BOBY_AUDIT_JSONL_PATH: join(root, "audit.jsonl"),
});
mkdirSync(process.env.BOBY_PROJECTS_ROOT!, { recursive: true });
const { db, createProject, createPatchProposal, decidePatchProposal, getPatchProposal } = await import("../db.ts");
const { ensureRepoExists, getRepoHead } = await import("./workspace.ts");
const { applyPatchProposal } = await import("./apply.ts");
const { assertPatchVerification, createVerifiedPatchProposal } = await import("./patch_verification.ts");
after(() => { db.close(); rmSync(root, { recursive: true, force: true }); });

for (const verification of ["unverified", "failed", "verified"] as const) {
  test(`approved ${verification} without server receipt stops before any sandbox`, async () => {
    const repo = await ensureRepoExists(`admission-${verification}`);
    const project = createProject(verification, null, undefined, `admission-${verification}`, repo);
    const patch = createPatchProposal({ projectId: project.id, title: "fixture", diffText: "fixture diff\n",
      baseRef: (await getRepoHead(repo))!, verification });
    decidePatchProposal(patch.id, "approved", null);
    let calls = 0;
    await assert.rejects(applyPatchProposal({
      project, patch: getPatchProposal(patch.id)!, writeEnabledOverride: true,
      sandboxApplyRunner: async () => { calls++; throw new Error("SENTINEL_RUNNER_REACHED"); },
    }), /preuve de vérification/);
    assert.equal(calls, 0);
  });
}

function seededProof() {
  // White-box storage/admission fixture, NOT a real verification attestation.
  const project = createProject("receipt fixture", null);
  const patch = createPatchProposal({ projectId: project.id, title: "receipt", diffText: "bounded fixture diff",
    baseRef: "a".repeat(40), verification: "verified" });
  decidePatchProposal(patch.id, "approved", null);
  db.prepare(`INSERT INTO patch_verification_receipts VALUES (?,?,?,?,?,?,?,?,1)`).run(
    patch.id, project.id, patch.base_ref, createHash("sha256").update(patch.diff_text).digest("hex"),
    "b".repeat(64), "npm test --silent", "fixture-run", new Date().toISOString());
  return getPatchProposal(patch.id)!;
}

test("current receipt survives a new process; receipt rows cannot be rewritten or removed", () => {
  const patch = seededProof();
  assert.doesNotThrow(() => assertPatchVerification(patch));
  assert.throws(() => db.prepare("UPDATE patch_verification_receipts SET command=? WHERE patch_id=?").run("forged", patch.id), /immutable/);
  assert.throws(() => db.prepare("DELETE FROM patch_verification_receipts WHERE patch_id=?").run(patch.id), /immutable/);
  const source = new URL("./patch_verification.ts", import.meta.url).href;
  const data = new URL("../db.ts", import.meta.url).href;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e",
    `const {assertPatchVerification}=await import(process.argv[1]); const {getPatchProposal,db}=await import(process.argv[2]); assertPatchVerification(getPatchProposal(process.argv[3])); db.close();`,
    source, data, patch.id], { env: process.env, encoding: "utf8", timeout: 10_000 });
  assert.equal(child.status, 0, child.stderr);
});

for (const [field, value] of [["diff_text", "changed"], ["base_ref", "c".repeat(40)],
  ["project_id", "different-project"], ["verification", "unverified"], ["status", "rejected"]]) {
  test(`durable proof rejects a later change to ${field}`, () => {
    const patch = seededProof();
    // Field names are this fixed test matrix, never external input.
    const updates: Record<string, string> = {
      diff_text: "UPDATE patch_proposals SET diff_text=? WHERE id=?", base_ref: "UPDATE patch_proposals SET base_ref=? WHERE id=?",
      project_id: "UPDATE patch_proposals SET project_id=? WHERE id=?", verification: "UPDATE patch_proposals SET verification=? WHERE id=?",
      status: "UPDATE patch_proposals SET status=? WHERE id=?",
    };
    db.prepare(updates[field]).run(field === "project_id" ? createProject("another project", null).id : value, patch.id);
    assert.throws(() => assertPatchVerification(patch), /preuve de vérification/);
    assert.throws(() => assertPatchVerification(getPatchProposal(patch.id)!), /preuve de vérification/);
  });
}

test("caller-supplied and deserialized verification results cannot mint receipts", () => {
  const patch = seededProof();
  const before = db.prepare("SELECT count(*) AS n FROM patch_verification_receipts").get();
  const forged = { ran: true, ok: true, isolated: true, exitCode: 0, signal: null, timedOut: false,
    command: "npm test --silent", cwd: root, contentIdentity: "b".repeat(64), stdoutTruncated: false, stderrTruncated: false,
    stdout: "", stderr: "", summary: "PASS", durationMs: 1 };
  assert.throws(() => createVerifiedPatchProposal({ proposal: {projectId: patch.project_id, title: "forged", diffText: patch.diff_text},
    workspacePath: root, engineRunId: "fake", result: Object.freeze(forged) }), /authentique/);
  assert.deepEqual(db.prepare("SELECT count(*) AS n FROM patch_verification_receipts").get(), before);
});
