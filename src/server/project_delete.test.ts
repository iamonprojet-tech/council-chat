import "./test_helpers/force_test_db.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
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

test("projet : refusé tant qu'une construction tourne", () => {
  const { project, dir } = projetBoby("En construction", "en-construction");
  setProjectArchived(project.id, true);
  db.exec("CREATE TABLE IF NOT EXISTS project_builds (id TEXT PRIMARY KEY, project_id TEXT, status TEXT)");
  db.prepare("INSERT INTO project_builds (id, project_id, status) VALUES ('b1', ?, 'running')").run(project.id);
  assert.deepEqual(deleteProjectForever(project.id), { outcome: "busy" });
  assert.ok(getProject(project.id) && existsSync(dir));
});
