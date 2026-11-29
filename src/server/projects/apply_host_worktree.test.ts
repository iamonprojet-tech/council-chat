// Application d'un patch sans cage (mode « copie isolée », réglage du serveur) : possible
// seulement sur accord humain explicite `allowUnverified`, jamais en créant une fausse
// preuve de tests, et sans relâcher le verdict BLOCK du council. Dépôt Git réel, aucun Docker.

import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, beforeEach, test } from "node:test";

// realpath : sous macOS /var est un lien, et la racine des worktrees doit être canonique.
const TMP = realpathSync(mkdtempSync(join(tmpdir(), "boby-apply-host-")));
process.env.BOBY_PROJECTS_ROOT = join(TMP, "projects");
process.env.BOBY_DATA_ROOT = TMP;
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
mkdirSync(process.env.BOBY_PROJECTS_ROOT, { recursive: true });

const { db, createPatchProposal, createProject, decidePatchProposal, getPatchProposal, listAuditEvents } = await import("../db.ts");
const { applyPatchProposal, PatchApplyError } = await import("./apply.ts");
const { ensureRepoExists, getRepoHead } = await import("./workspace.ts");

after(() => {
  try { db.close(); } catch { /* */ }
  rmSync(TMP, { recursive: true, force: true });
});

const saved = { mode: process.env.BOBY_EXECUTOR_HOST_WORKTREE, dedicated: process.env.BOBY_DOCKER_REQUIRE_DEDICATED };
beforeEach(() => { delete process.env.BOBY_EXECUTOR_HOST_WORKTREE; delete process.env.BOBY_DOCKER_REQUIRE_DEDICATED; });
afterEach(() => {
  for (const [key, value] of [["BOBY_EXECUTOR_HOST_WORKTREE", saved.mode], ["BOBY_DOCKER_REQUIRE_DEDICATED", saved.dedicated]] as const) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});

/** Projet réel + patch approuvé, sans aucune preuve de vérification (comme une mission sans tests). */
async function unverifiedApproved(slug: string) {
  const repo = await ensureRepoExists(slug);
  const project = createProject(slug, null, undefined, slug, repo);
  writeFileSync(join(repo, "index.html"), "<p>avant</p>\n");
  execFileSync("git", ["add", "index.html"], { cwd: repo });
  execFileSync("git", ["commit", "-q", "-m", "base"], { cwd: repo });
  const baseRef = (await getRepoHead(repo))!;
  writeFileSync(join(repo, "index.html"), "<p>après</p>\n");
  const diff = execFileSync("git", ["diff", "--no-color", "HEAD"], { cwd: repo, encoding: "utf8" });
  execFileSync("git", ["checkout", "--", "index.html"], { cwd: repo });
  const created = createPatchProposal({ projectId: project.id, title: "site", diffText: diff, baseRef });
  decidePatchProposal(created.id, "approved", null);
  return { project: { id: project.id, repo_path: repo, slug }, patch: getPatchProposal(created.id)!, repo };
}

const refusesVerification = (e: unknown): boolean => e instanceof PatchApplyError && /preuve de vérification/.test(e.reason);

test("mode éteint : allowUnverified n'a aucun effet, la preuve reste exigée", async () => {
  const { project, patch, repo } = await unverifiedApproved("mode-eteint");
  await assert.rejects(applyPatchProposal({ project, patch, allowUnverified: true }), refusesVerification);
  assert.equal(readFileSync(join(repo, "index.html"), "utf8"), "<p>avant</p>\n");
});

test("mode actif sans accord explicite : refusé", async () => {
  process.env.BOBY_EXECUTOR_HOST_WORKTREE = "1";
  const { project, patch, repo } = await unverifiedApproved("sans-accord");
  await assert.rejects(applyPatchProposal({ project, patch }), refusesVerification);
  assert.equal(readFileSync(join(repo, "index.html"), "utf8"), "<p>avant</p>\n");
});

test("daemon dédié exigé (VPS) : le mode n'existe pas, même avec les deux drapeaux", async () => {
  process.env.BOBY_EXECUTOR_HOST_WORKTREE = "1";
  process.env.BOBY_DOCKER_REQUIRE_DEDICATED = "1";
  const { project, patch } = await unverifiedApproved("vps");
  await assert.rejects(applyPatchProposal({ project, patch, allowUnverified: true }), refusesVerification);
});

test("mode actif avec accord : appliqué sur l'hôte, tracé, et le patch reste « unverified »", async () => {
  process.env.BOBY_EXECUTOR_HOST_WORKTREE = "1";
  const { project, patch, repo } = await unverifiedApproved("avec-accord");
  const result = await applyPatchProposal({ project, patch, allowUnverified: true });
  assert.equal(result.applied, true);
  assert.equal(readFileSync(join(repo, "index.html"), "utf8"), "<p>après</p>\n");
  assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: repo, encoding: "utf8" }), "", "dépôt propre après fusion");

  const events = listAuditEvents(50) as Array<{ kind: string; payload: unknown }>;
  const payloadOf = (kind: string) => {
    const event = events.find((e) => e.kind === kind && JSON.stringify(e.payload).includes(patch.id));
    return event ? JSON.stringify(event.payload) : null;
  };
  assert.ok(payloadOf("security.patch_unverified_apply"), "l'accord sans preuve doit être audité");
  assert.match(payloadOf("patch.applied") ?? "", /host-worktree/);
  // Aucune fausse preuve : ni reçu, ni statut « verified ».
  assert.equal(getPatchProposal(patch.id)!.verification, "unverified");
  assert.equal(db.prepare("SELECT 1 FROM patch_verification_receipts WHERE patch_id=?").get(patch.id), undefined);
});

test("mode actif avec accord : un verdict BLOCK du council reste bloquant", async () => {
  process.env.BOBY_EXECUTOR_HOST_WORKTREE = "1";
  const { project, patch, repo } = await unverifiedApproved("block");
  const sessionId = randomUUID();
  const ts = new Date().toISOString();
  db.prepare("INSERT INTO council_sessions (id, job_id, diff_bytes, created_at, finished_at, summary) VALUES (?,?,?,?,?,?)")
    .run(sessionId, patch.id, 10, ts, ts, "seed");
  db.prepare(`INSERT INTO council_votes (id, session_id, agent, verdict, findings_json, next_action, duration_ms, raw_output, created_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(randomUUID(), sessionId, "claude", "BLOCK", "[]", null, 1, "", ts);
  await assert.rejects(
    applyPatchProposal({ project, patch, allowUnverified: true }),
    (e: unknown) => e instanceof PatchApplyError && /BLOCK/.test(e.reason),
  );
  assert.equal(readFileSync(join(repo, "index.html"), "utf8"), "<p>avant</p>\n");
});
