import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { after, test } from "node:test";
import Fastify from "fastify";
const root = mkdtempSync(join(tmpdir(), "boby-static-project-"));
process.env.BOBY_DATA_ROOT = root; process.env.BOBY_DB_PATH = join(root, "db.sqlite");
process.env.BOBY_PROJECTS_ROOT = join(root, "projects"); process.env.NODE_ENV = "test";
const { prepareStaticProject, projectDescription } = await import("./static_project.ts");
const { provisionProjectWorkspace, projectDirFor, repoPathFor } = await import("./workspace.ts");
const { db, getProjectBySlug, listAuditEvents, updateProject } = await import("../db.ts");
const registry = await import("../mcp/gateway/tools_registry.ts");
const { registerProjectLifecycleRoutes } = await import("./routes.ts");
after(() => { db.close(); rmSync(root, { recursive: true, force: true }); });
const request = (name: string) => ({ user_id: "bibi", template_id: "web-vitrine", name, inputs: { description: "Un site <personnel>", name: "nom trompeur" } });

test("préparation native sans registre MCP : quatre fichiers, état vrai, aucun faux workflow", async () => {
  registry._resetForTest();
  const result = await prepareStaticProject(request("Atelier Exact"));
  assert.equal(result.ok, true, result.error); assert.equal(result.project!.status, "completed");
  assert.equal(result.project!.last_workflow_id, null); assert.equal(result.workflow, undefined);
  const repo = result.project!.repo_path!;
  for (const name of ["package.json", "index.html", "styles.css", "build.mjs"]) assert.equal(existsSync(join(repo, name)), true);
  assert.equal(existsSync(join(repo, "dist")), false, "aucun build pendant préparation");
  const html = readFileSync(join(repo, "index.html"), "utf8");
  assert.match(html, /Atelier Exact/); assert.ok(!html.includes("nom trompeur")); assert.match(html, /&lt;personnel&gt;/);
  const events = listAuditEvents(20); assert.ok(events.some((event) => event.kind === "project.static.prepared"));
});

test("le catalogue natif reste disponible ; les autres modèles gardent leur dépendance MCP", async () => {
  const app = Fastify(); registerProjectLifecycleRoutes(app);
  try {
    const res = await app.inject("/api/projects/templates");
    const list = res.json().templates;
    assert.equal(list.find((item: { id: string }) => item.id === "web-vitrine").available, true);
    assert.equal(list.find((item: { id: string }) => item.id === "web-blog").available, false);
  } finally { await app.close(); }
});

test("le moteur retrouve les quatre sources exactes dans un clone du site natif", async () => {
  const result = await prepareStaticProject(request("Sources moteur")); assert.equal(result.ok, true, result.error);
  const { inspectProjectWorkspaceCleanliness, ensureEngineWorkspace } = await import("../engine/workspace_context.ts");
  const initial = await inspectProjectWorkspaceCleanliness(result.project!.id); assert.equal(initial.clean, true);
  const clone = await ensureEngineWorkspace({ projectId: result.project!.id, goal: "Vérifier les sources", runId: "static-sources-test" });
  assert.notEqual(clone.repoPath, clone.targetRepoPath);
  for (const name of ["package.json", "index.html", "styles.css", "build.mjs"]) {
    assert.deepEqual(readFileSync(join(clone.repoPath, name)), readFileSync(join(result.project!.repo_path!, name)));
  }
  assert.equal((await inspectProjectWorkspaceCleanliness(result.project!.id)).clean, true);
  const event = listAuditEvents(20).find((event) => event.kind === "project.static.prepared" && event.payload.projectId === result.project!.id);
  assert.equal(event?.payload.sourceCommit, clone.baseRef);
});

test("un fichier étranger ajouté pendant la préparation est conservé sans être versionné", async () => {
  const pending = prepareStaticProject(request("Ajout étranger"));
  writeFileSync(join(repoPathFor("ajout-etranger"), "manuel.txt"), "à conserver");
  const result = await pending; assert.equal(result.ok, false); assert.match(result.error!, /hors recette/);
  assert.equal(getProjectBySlug("ajout-etranger")!.status, "failed");
  assert.equal(readFileSync(join(repoPathFor("ajout-etranger"), "manuel.txt"), "utf8"), "à conserver");
});

test("une réservation exclusive refuse un dossier ou lien préexistant sans le modifier", async () => {
  mkdirSync(projectDirFor("existant")); writeFileSync(join(projectDirFor("existant"), "keep"), "intact");
  await assert.rejects(provisionProjectWorkspace("existant", true), /EEXIST/);
  assert.equal(readFileSync(join(projectDirFor("existant"), "keep"), "utf8"), "intact");
  symlinkSync(root, projectDirFor("lien"));
  await assert.rejects(provisionProjectWorkspace("lien", true), /EEXIST/);
  const result = await prepareStaticProject(request("Existant"));
  assert.equal(result.ok, true, result.error); assert.equal(result.project!.slug, "existant-2");
});

test("deux créations concurrentes réservent deux dossiers sans écrasement", async () => {
  const [a, b] = await Promise.all([prepareStaticProject(request("Concurrent")), prepareStaticProject(request("Concurrent"))]);
  assert.equal(a.ok, true, a.error); assert.equal(b.ok, true, b.error);
  assert.notEqual(a.project!.repo_path, b.project!.repo_path);
});

test("un échec partiel conserve les fichiers et ne publie pas une préparation réussie", async () => {
  const pending = prepareStaticProject(request("Partiel"));
  // Le mkdir exclusif a déjà eu lieu avant le premier await de git init.
  writeFileSync(join(repoPathFor("partiel"), "index.html"), "préexistant du test");
  const result = await pending;
  assert.equal(result.ok, false); assert.match(result.error!, /EEXIST/);
  assert.equal(getProjectBySlug("partiel")!.status, "failed");
  assert.equal(readFileSync(join(repoPathFor("partiel"), "index.html"), "utf8"), "préexistant du test");
});

test("refuse les entrées hors recette ou hors bornes avant création", async () => {
  for (const patch of [{ template_id: "web-blog" }, { name: " " }, { name: "n".repeat(201) }, { inputs: {} },
    { inputs: { description: " " } }, { inputs: { description: "x".repeat(4001) } },
    { inputs: { description: "site", domain: [] } }, { inputs: { description: "site", domain: "d".repeat(254) } }]) {
    const result = await prepareStaticProject({ ...request("Invalid"), ...patch });
    assert.equal(result.ok, false); assert.equal(existsSync(projectDirFor("invalid")), false);
  }
});


test("bootstrap Git ignore configuration, hooks, signature et dépôt imposés par l'environnement", async () => {
  const hooks = join(root, "host-hooks"); mkdirSync(hooks);
  writeFileSync(join(hooks, "pre-commit"), "#!/bin/sh\nexit 87\n"); chmodSync(join(hooks, "pre-commit"), 0o755);
  const global = join(root, "host-gitconfig");
  writeFileSync(global, `[core]\n hooksPath = ${hooks}\n[commit]\n gpgSign = true\n[init]\n templateDir = ${hooks}\n`);
  const saved = { GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, GIT_DIR: process.env.GIT_DIR, GIT_WORK_TREE: process.env.GIT_WORK_TREE };
  Object.assign(process.env, { GIT_CONFIG_GLOBAL: global, GIT_DIR: join(root, "outside.git"), GIT_WORK_TREE: root });
  try {
    const result = await prepareStaticProject(request("Git confiné"));
    assert.equal(result.ok, true, result.error);
    assert.equal(existsSync(join(root, "outside.git")), false);
    assert.equal(existsSync(join(result.project!.repo_path!, ".git/hooks/pre-commit")), false);
  } finally {
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
});

test("préparation laissée planning au boot devient failed sans effacer ses sources", async () => {
  const result = await prepareStaticProject(request("Interrompu")); assert.equal(result.ok, true, result.error);
  updateProject(result.project!.id, { status: "planning" });
  const { reconcileProjectsAtBoot } = await import("./lifecycle.ts"); reconcileProjectsAtBoot();
  assert.equal(getProjectBySlug(result.project!.slug!)!.status, "failed");
  assert.equal(existsSync(join(result.project!.repo_path!, "index.html")), true);
});

test("la description saisie est relue telle quelle depuis le site (symboles et retours à la ligne compris)", async () => {
  const saisie = 'Boulangerie "Chez Léa" & fils <bio>\nPain au levain, l\'après-midi.';
  const result = await prepareStaticProject({ ...request("Chez Léa"), inputs: { description: saisie } });
  assert.equal(result.ok, true, result.error);
  assert.equal(projectDescription(result.project!.repo_path), saisie);
  assert.equal(projectDescription(null), null);
  assert.equal(projectDescription(join(root, "absent")), null);
});
