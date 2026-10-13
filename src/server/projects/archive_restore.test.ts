import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";

process.env.BOBY_DB_PATH = join(tmpdir(), `boby-project-archive-${process.pid}.sqlite`);

const {
  archiveProject,
  createProject,
  getProject,
  listProjects,
  listProjectSlugs,
  setProjectArchived,
  db,
} = await import("../db.ts");

beforeEach(() => {
  db.exec("DELETE FROM projects");
});

test("Projet suit la transition active → archivé → restauré sans suppression", () => {
  const project = createProject("Projet restaurable", null);
  assert.deepEqual(listProjects("active").map((p) => p.id), [project.id]);
  assert.deepEqual(listProjects("archived"), []);

  assert.equal(setProjectArchived(project.id, true), true);
  assert.deepEqual(listProjects("active"), []);
  assert.deepEqual(listProjects("archived").map((p) => p.id), [project.id]);
  assert.ok(getProject(project.id)?.archived_at, "la ligne et ses données existent encore");

  assert.equal(setProjectArchived(project.id, false), true);
  assert.deepEqual(listProjects("active").map((p) => p.id), [project.id]);
  assert.deepEqual(listProjects("archived"), []);
  assert.equal(getProject(project.id)?.archived_at, null);
});

test("setProjectArchived refuse seulement un projet inexistant", () => {
  assert.equal(setProjectArchived("missing", true), false);
  assert.equal(setProjectArchived("missing", false), false);
});

test("helpers Projet conservent les défauts historiques et listent les slugs", () => {
  const first = createProject("Premier", null, undefined, "premier");
  const second = createProject("Second", null, undefined, "second");
  assert.equal(archiveProject(first.id), true);
  assert.deepEqual(listProjects().map((project) => project.id), [second.id]);
  assert.deepEqual(new Set(listProjects(true).map((project) => project.id)), new Set([first.id, second.id]));
  assert.deepEqual(listProjects(false).map((project) => project.id), [second.id]);
  assert.deepEqual(new Set(listProjectSlugs()), new Set(["premier", "second"]));
});
