import { test, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

// DB + workspace racine ISOLÉS (jamais la prod — cf feedback tests-force-db-path).
const TMP = `/tmp/boby-self-audit-test-${process.pid}`;
const LIVE = resolve(TMP, "live");
const PROJECTS = resolve(TMP, "projects");
process.env.BOBY_DB_PATH = resolve(TMP, "db.sqlite");
process.env.BOBY_PROJECTS_ROOT = PROJECTS;
process.env.BOBY_SELF_REPO = LIVE;

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@t",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@t",
    },
  }).trim();
}

const mod = await import("./self_audit.ts");
const db = await import("../db.ts");

before(() => {
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(PROJECTS, { recursive: true });
  mkdirSync(LIVE, { recursive: true });
  // Dépôt live : 1 fichier tracké + 1 secret gitignoré.
  git(LIVE, "init", "-q");
  writeFileSync(resolve(LIVE, ".gitignore"), ".env\n");
  writeFileSync(resolve(LIVE, "tracked.txt"), "v1\n");
  writeFileSync(resolve(LIVE, ".env"), "SECRET=topsecret\n");
  git(LIVE, "add", "-A");
  git(LIVE, "commit", "-q", "-m", "init");
});

test("clone créé : code committé présent, secret absent, projet enregistré", async () => {
  const ws = await mod.ensureSelfAuditWorkspace();
  assert.equal(ws.slug, mod.SELF_PROJECT_SLUG);
  assert.equal(ws.created, true);
  // Le clone contient le fichier tracké…
  assert.ok(existsSync(resolve(ws.repoPath, "tracked.txt")), "tracked.txt cloné");
  // …mais PAS le secret gitignoré (garantie zéro-secret).
  assert.ok(!existsSync(resolve(ws.repoPath, ".env")), ".env (secret) exclu du clone");
  // Projet boby-self enregistré.
  const p = db.getProjectBySlug(mod.SELF_PROJECT_SLUG);
  assert.ok(p, "projet boby-self enregistré");
  assert.equal(p!.id, ws.projectId);
});

test("resync = rollback : efface les résidus et suit le HEAD live", async () => {
  const first = await mod.ensureSelfAuditWorkspace();
  // Résidu d'un run précédent : fichier non-tracké + modif d'un fichier tracké.
  writeFileSync(resolve(first.repoPath, "junk.txt"), "leftover\n");
  writeFileSync(resolve(first.repoPath, "tracked.txt"), "DIRTY\n");
  // Le live avance (nouveau commit).
  writeFileSync(resolve(LIVE, "added.txt"), "new\n");
  git(LIVE, "add", "-A");
  git(LIVE, "commit", "-q", "-m", "second");

  const again = await mod.ensureSelfAuditWorkspace();
  assert.equal(again.created, false, "projet déjà existant → created=false");
  // Résidus effacés.
  assert.ok(!existsSync(resolve(again.repoPath, "junk.txt")), "fichier non-tracké nettoyé");
  // Fichier tracké restauré à l'état live.
  const tracked = execFileSync("cat", [resolve(again.repoPath, "tracked.txt")], { encoding: "utf8" });
  assert.equal(tracked, "v1\n", "fichier tracké réaligné sur le HEAD live");
  // Nouveau commit live répercuté.
  assert.ok(existsSync(resolve(again.repoPath, "added.txt")), "nouveau fichier live présent après resync");
});

test("repoPath = symlink → refusé AVANT toute opération destructive", async () => {
  const { symlinkSync, rmSync: rm } = await import("node:fs");
  const repoPath = resolve(PROJECTS, mod.SELF_PROJECT_SLUG, "repo");
  // Remplace le clone réel par un lien symbolique vers une cible hors workspace.
  rm(repoPath, { recursive: true, force: true });
  const decoy = resolve(TMP, "decoy");
  mkdirSync(decoy, { recursive: true });
  symlinkSync(decoy, repoPath);
  await assert.rejects(() => mod.ensureSelfAuditWorkspace(), /symbolique/);
  // La cible du symlink n'a PAS été touchée (rien d'écrit/effacé dedans).
  assert.ok(existsSync(decoy), "cible du symlink intacte");
});

test("verrou self-audit : test-and-set atomique acquire/release", () => {
  assert.equal(mod.tryAcquireSelfAudit(), true, "1er acquire réussit");
  assert.equal(mod.tryAcquireSelfAudit(), false, "2e acquire refusé (déjà en vol)");
  mod.releaseSelfAudit();
  assert.equal(mod.tryAcquireSelfAudit(), true, "après release, acquire réussit");
  mod.releaseSelfAudit();
});

test("objectif self-audit : livraison locale seulement, aucune publication", () => {
  assert.match(mod.SELF_AUDIT_GOAL, /uniquement dans le workspace isolé déjà fourni/);
  assert.match(mod.SELF_AUDIT_GOAL, /aucun commit/);
  assert.match(mod.SELF_AUDIT_GOAL, /aucun push/);
  assert.match(mod.SELF_AUDIT_GOAL, /aucune pull request/);
  assert.match(mod.SELF_AUDIT_GOAL, /DIFF LOCAL/);
});

test("repo live non-git → erreur claire", async () => {
  const notGit = resolve(TMP, "notgit");
  mkdirSync(notGit, { recursive: true });
  const saved = process.env.BOBY_SELF_REPO;
  process.env.BOBY_SELF_REPO = notGit;
  await assert.rejects(() => mod.ensureSelfAuditWorkspace(), /non-git|introuvable/);
  process.env.BOBY_SELF_REPO = saved;
});
