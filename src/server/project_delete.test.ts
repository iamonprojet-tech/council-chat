import "./test_helpers/force_test_db.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "boby-projets-"));
process.env.BOBY_PROJECTS_ROOT = root;
const { createConversation, createProject, getConversation, getProject, setProjectArchived, bindConversationProjectIfUnset, db } = await import("./db.ts");
const { deleteProjectForever } = await import("./project_delete.ts");

function projetBoby(name: string, slug: string, rootPath: string | null = null) {
  const repo = join(root, slug, "repo");
  mkdirSync(repo, { recursive: true });
  writeFileSync(join(repo, "index.html"), "<h1>x</h1>");
  return { project: createProject(name, rootPath, undefined, slug, repo), dir: join(root, slug) };
}

test("projet : refusé tant qu'il n'est pas archivé, puis fiche et dossier partent, la discussion reste", () => {
  const { project, dir } = projetBoby("À effacer", "a-effacer");
  const conv = createConversation("Discussion liée", "direct");
  bindConversationProjectIfUnset(conv.id, project.id);
  assert.deepEqual(deleteProjectForever(project.id), { outcome: "not_archived" });
  assert.ok(getProject(project.id) && existsSync(dir), "rien n'a bougé");
  setProjectArchived(project.id, true);
  assert.deepEqual(deleteProjectForever(project.id), { outcome: "deleted", keptFolder: null });
  assert.equal(getProject(project.id), null);
  assert.equal(existsSync(dir), false);
  assert.equal(getConversation(conv.id)?.project_id, null, "la discussion est gardée, seul le lien disparaît");
  assert.deepEqual(deleteProjectForever(project.id), { outcome: "missing" });
  assert.deepEqual(deleteProjectForever("../../etc"), { outcome: "missing" });
});

test("projet : le dossier désigné par l'utilisateur n'est jamais effacé", () => {
  const externe = mkdtempSync(join(tmpdir(), "boby-externe-"));
  writeFileSync(join(externe, "precieux.txt"), "à moi");
  const a = projetBoby("Avec dossier à moi", "avec-dossier", externe);
  setProjectArchived(a.project.id, true);
  assert.deepEqual(deleteProjectForever(a.project.id), { outcome: "deleted", keptFolder: externe });
  assert.ok(existsSync(join(externe, "precieux.txt")));
  assert.equal(existsSync(a.dir), false, "le dossier créé par Boby, lui, est effacé");
  // Un repo_path hors de la racine de Boby n'est pas le sien : on retire la fiche, le dossier reste.
  const p = createProject("Repo ailleurs", null, undefined, "repo-ailleurs", externe);
  setProjectArchived(p.id, true);
  assert.deepEqual(deleteProjectForever(p.id), { outcome: "deleted", keptFolder: externe });
  assert.ok(existsSync(join(externe, "precieux.txt")));
  // Un dossier de slug devenu lien symbolique vers l'extérieur n'est pas suivi.
  symlinkSync(externe, join(root, "lien-sortant"));
  const lien = createProject("Lien", null, undefined, "lien-sortant", join(root, "lien-sortant", "repo"));
  setProjectArchived(lien.id, true);
  assert.equal(deleteProjectForever(lien.id).outcome, "deleted");
  assert.ok(existsSync(join(externe, "precieux.txt")));
});

test("projet : refusé tant qu'une construction tourne", async () => {
  const { project, dir } = projetBoby("En construction", "en-construction");
  setProjectArchived(project.id, true);
  (await import("./projects/builds.ts")).initProjectBuildStore(); // la vraie table des constructions
  db.prepare("INSERT INTO project_builds (id, project_id, request_key, status, created_at) VALUES ('b1', ?, 'k1', 'running', ?)").run(project.id, new Date().toISOString());
  try {
    assert.deepEqual(deleteProjectForever(project.id), { outcome: "busy" });
    assert.ok(getProject(project.id) && existsSync(dir));
  } finally {
    db.prepare("DELETE FROM project_builds WHERE id = 'b1'").run(); // une seule construction active dans toute la base
  }
});

test("projet : la route DELETE exige l'accord, répond 404/409/200", async () => {
  const { buildApp, SESSION_TTL, SESSION_COOKIE } = await import("./app.ts");
  const { createAuthSession } = await import("./db.ts");
  const { app } = await buildApp({ port: 9994 });
  await app.ready();
  const headers = { cookie: `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}`, "content-type": "application/json" };
  const del = (id: string, payload?: unknown) => app.inject({ method: "DELETE", url: `/api/projects/${id}`, headers, payload: payload as object | undefined });
  const { project, dir } = projetBoby("Par la route", "par-la-route");
  assert.equal((await del(project.id)).statusCode, 400);
  assert.equal((await del(project.id, { confirm: true })).statusCode, 409, "non archivé");
  assert.equal((await del("inconnu-0000", { confirm: true })).statusCode, 404);
  setProjectArchived(project.id, true);
  const ok = await del(project.id, { confirm: true });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().keptFolder, null);
  assert.equal(existsSync(dir), false);
  await app.close();
});

test("projet : si le dossier résiste à l'effacement, la fiche part et le dossier est signalé", { skip: process.getuid?.() === 0 }, () => {
  const { project, dir } = projetBoby("Verrouillé", "verrouille");
  const verrou = join(dir, "repo", "verrou");
  mkdirSync(verrou);
  writeFileSync(join(verrou, "a.txt"), "x");
  chmodSync(verrou, 0o500);
  setProjectArchived(project.id, true);
  try {
    assert.deepEqual(deleteProjectForever(project.id), { outcome: "deleted", keptFolder: realpathSync.native(dir) });
    assert.equal(getProject(project.id), null);
  } finally { chmodSync(verrou, 0o700); }
});
