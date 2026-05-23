// PR3 — tests patch apply.

import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, beforeEach, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-apply-test-"));
process.env.BOBY_PROJECTS_ROOT = join(TMP, "projects");
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
mkdirSync(process.env.BOBY_PROJECTS_ROOT, { recursive: true });

const { db, createPatchProposal, createProject, decidePatchProposal, listAuditEvents } = await import("../db.ts");
const { applyPatchProposal, PatchApplyError } = await import("./apply.ts");
const { WriteRefusedError } = await import("./guards.ts");
const { ensureRepoExists, getRepoHead } = await import("./workspace.ts");

after(() => {
  try { db.close(); } catch { /* */ }
  rmSync(TMP, { recursive: true, force: true });
});

beforeEach(() => {
  // FK: patch_proposals → projects, donc on supprime patches d'abord.
  db.prepare("DELETE FROM patch_proposals").run();
  db.prepare("DELETE FROM projects").run();
  // audit_events est append-only (trigger SQL) — on ne le purge pas, on
  // filtre les events récents dans les assertions à la place.
});

let savedSandbox: string | undefined;
beforeEach(() => { savedSandbox = process.env.BOBY_SANDBOX_ACTIVE; });
afterEach(() => {
  if (savedSandbox === undefined) delete process.env.BOBY_SANDBOX_ACTIVE;
  else process.env.BOBY_SANDBOX_ACTIVE = savedSandbox;
});

async function makeProject(slug: string) {
  const repo = await ensureRepoExists(slug);
  const p = createProject(slug, null, undefined, slug, repo);
  return { id: p.id, repo_path: repo, slug };
}

function approve(patchId: string): void {
  decidePatchProposal(patchId, "approved", null);
}

function fetchPatch(id: string) {
  const row = db.prepare("SELECT * FROM patch_proposals WHERE id = ?").get(id) as Record<string, unknown>;
  return {
    id: row.id as string,
    project_id: row.project_id as string,
    title: row.title as string,
    diff_text: row.diff_text as string,
    base_ref: row.base_ref as string | null,
    author: row.author as string,
    status: row.status as "pending" | "approved" | "rejected",
    created_at: row.created_at as string,
    decided_at: row.decided_at as string | null,
    decision_reason: row.decision_reason as string | null,
  };
}

// Helper : crée un fichier dans le repo, commit, retourne le diff modifiant ce fichier
async function setupRepoWithFile(slug: string): Promise<{ project: { id: string; repo_path: string; slug: string }; baseRef: string; diff: string }> {
  const project = await makeProject(slug);
  // Premier commit d'un README pour avoir un fichier à modifier
  writeFileSync(join(project.repo_path, "README.md"), "hello\n");
  execFileSync("git", ["add", "README.md"], { cwd: project.repo_path });
  execFileSync("git", ["commit", "-q", "-m", "add readme"], { cwd: project.repo_path });
  const baseRef = (await getRepoHead(project.repo_path))!;
  // Modifier et garder le diff
  writeFileSync(join(project.repo_path, "README.md"), "world\n");
  const diff = execFileSync("git", ["diff", "--no-color", "HEAD"], {
    cwd: project.repo_path,
    encoding: "utf8",
  });
  // Reset le working tree pour repartir propre
  execFileSync("git", ["checkout", "--", "README.md"], { cwd: project.repo_path });
  return { project, baseRef, diff };
}

describe("applyPatchProposal — refus", () => {
  it("refuse si patch non approved (status=pending)", async () => {
    const { project, baseRef, diff } = await setupRepoWithFile("apply-not-approved");
    const patch = createPatchProposal({
      projectId: project.id,
      title: "T",
      diffText: diff,
      baseRef,
    });
    await assert.rejects(
      applyPatchProposal({ project, patch, writeEnabledOverride: true }),
      (e: unknown) => e instanceof PatchApplyError && e.reason.includes("non approved"),
    );
  });

  it("refuse en prod (wired=false hardcodé) — message 'not wired yet'", async () => {
    const { project, baseRef, diff } = await setupRepoWithFile("apply-sandbox-off");
    const patch = createPatchProposal({
      projectId: project.id, title: "T", diffText: diff, baseRef,
    });
    approve(patch.id);
    const approved = fetchPatch(patch.id);
    delete process.env.BOBY_SANDBOX_ACTIVE;
    await assert.rejects(
      applyPatchProposal({ project, patch: approved }),
      (e: unknown) =>
        e instanceof WriteRefusedError &&
        e.reason === "workspace write executor not wired yet",
    );
  });

  it("refuse même si BOBY_SANDBOX_ACTIVE=true (wired prioritaire)", async () => {
    // Cas critique audit Bibi : opt-in fait + on suppose Docker dispo
    // → quand même 403 "not wired yet". Personne ne doit jamais croire
    // que opt-in suffit.
    const { project, baseRef, diff } = await setupRepoWithFile("apply-optin-but-not-wired");
    const patch = createPatchProposal({
      projectId: project.id, title: "T", diffText: diff, baseRef,
    });
    approve(patch.id);
    const approved = fetchPatch(patch.id);
    process.env.BOBY_SANDBOX_ACTIVE = "true";
    await assert.rejects(
      applyPatchProposal({ project, patch: approved }),
      (e: unknown) =>
        e instanceof WriteRefusedError &&
        e.reason === "workspace write executor not wired yet",
    );
  });

  it("refuse si base_ref mismatch (repo a divergé)", async () => {
    const { project, baseRef, diff } = await setupRepoWithFile("apply-base-mismatch");
    const patch = createPatchProposal({
      projectId: project.id, title: "T", diffText: diff,
      baseRef: "deadbeef0000000000000000000000000000abcd",
    });
    approve(patch.id);
    const approved = fetchPatch(patch.id);
    void baseRef;
    await assert.rejects(
      applyPatchProposal({ project, patch: approved, writeEnabledOverride: true }),
      (e: unknown) => e instanceof PatchApplyError && e.reason.includes("base_ref"),
    );
  });

  it("refuse si project_id ne matche pas", async () => {
    const { project, baseRef, diff } = await setupRepoWithFile("apply-wrong-project");
    const patch = createPatchProposal({
      projectId: project.id, title: "T", diffText: diff, baseRef,
    });
    approve(patch.id);
    const approved = fetchPatch(patch.id);
    await assert.rejects(
      applyPatchProposal({
        project: { ...project, id: "other-id" },
        patch: approved,
        writeEnabledOverride: true,
      }),
      (e: unknown) => e instanceof PatchApplyError && e.reason.includes("ne correspond pas"),
    );
  });

  it("refuse si git apply --check échoue (diff invalide)", async () => {
    const project = await makeProject("apply-bad-diff");
    // Premier commit pour avoir HEAD
    writeFileSync(join(project.repo_path, "x.txt"), "a\n");
    execFileSync("git", ["add", "x.txt"], { cwd: project.repo_path });
    execFileSync("git", ["commit", "-q", "-m", "add x"], { cwd: project.repo_path });
    const head = (await getRepoHead(project.repo_path))!;
    const patch = createPatchProposal({
      projectId: project.id,
      title: "garbage",
      diffText: "this is not a diff at all\nnope\n",
      baseRef: head,
    });
    approve(patch.id);
    const approved = fetchPatch(patch.id);
    await assert.rejects(
      applyPatchProposal({ project, patch: approved, writeEnabledOverride: true }),
      (e: unknown) => e instanceof PatchApplyError && e.reason.includes("apply --check"),
    );
  });
});

describe("applyPatchProposal — happy path (avec sandbox override)", () => {
  it("applique le patch, crée un commit, audit présent", async () => {
    const { project, baseRef, diff } = await setupRepoWithFile("apply-happy");
    const patch = createPatchProposal({
      projectId: project.id, title: "Update README", diffText: diff, baseRef,
    });
    approve(patch.id);
    const approved = fetchPatch(patch.id);
    const result = await applyPatchProposal({
      project, patch: approved, writeEnabledOverride: true,
    });
    assert.equal(result.applied, true);
    assert.ok(result.commitSha && result.commitSha !== baseRef, "nouveau commit");
    // Le fichier doit avoir changé sur disque
    const content = readFileSync(join(project.repo_path, "README.md"), "utf8");
    assert.equal(content, "world\n");
    // Audit présent
    const evs = listAuditEvents(50).filter((e) => e.kind === "patch.applied");
    assert.ok(evs.length >= 1);
  });
});
