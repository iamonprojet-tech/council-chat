import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const root = mkdtempSync(join(tmpdir(), "boby-engine-workspace-"));
process.env.BOBY_PROJECTS_ROOT = join(root, "projects");
process.env.BOBY_DB_PATH = join(root, "test.sqlite");

const { ensureRepoExists } = await import("../projects/workspace.ts");
const { createProject, db } = await import("../db.ts");
const {
  closeAllFilesystemAdapters,
  getConvServerState,
  getOrCreateFilesystemAdapter,
  listFilesystemAdapterConvIds,
  setConvServerState,
  _resetFilesystemPool,
} = await import("../mcp/gateway/state.ts");
const { callTool, connectServer } = await import("../mcp/gateway/gateway.ts");
const { upsertEntry } = await import("../mcp/gateway/tools_registry.ts");
const { runAgenticLoop } = await import("../agentic/loop.ts");
const {
  ensureEngineWorkspace,
  cloneWorkspaceForRun,
  resolveExistingEngineWorkspace,
  buildEngineToolSpecs,
  buildWorkspaceSystemPrefix,
  prepareAgentWorkspace,
  projectRepoPath,
  stashWorkspaceChanges,
} = await import("./workspace_context.ts");

after(async () => {
  await closeAllFilesystemAdapters();
  try { db.close(); } catch { /* isolation test */ }
  rmSync(root, { recursive: true, force: true });
});

function commitFile(repo: string, name: string, content: string): void {
  writeFileSync(join(repo, name), content);
  execFileSync("git", ["add", "--", name], { cwd: repo });
  execFileSync("git", ["commit", "-q", "-m", `add ${name}`], { cwd: repo });
}

test("cloneWorkspaceForRun isole les écritures du repo canonique", async () => {
  const target = await ensureRepoExists("isolation");
  commitFile(target, "README.md", "canonique\n");
  const expectedHead = execFileSync("git", ["rev-parse", "HEAD"], { cwd: target, encoding: "utf8" }).trim();

  const ws = await cloneWorkspaceForRun(target, "run-isolation-1");
  assert.notEqual(ws.repoPath, target);
  assert.equal(ws.baseRef, expectedHead);
  // Sur macOS, init et clone posent core.ignorecase=true, que le workspace scellé refuse à
  // la livraison : le dépôt du projet et le clone du run doivent tous deux l'avoir à false.
  for (const repo of [target, ws.repoPath]) {
    assert.equal(execFileSync("git", ["config", "--get", "core.ignorecase"], { cwd: repo, encoding: "utf8" }).trim(), "false");
  }
  writeFileSync(join(ws.repoPath, "README.md"), "modifie dans le clone\n");

  assert.equal(readFileSync(join(target, "README.md"), "utf8"), "canonique\n");
  assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: target, encoding: "utf8" }), "");
});

test("ensureEngineWorkspace renvoie cible + base_ref et un clone dédié", async () => {
  const target = await ensureRepoExists("project-target");
  const project = createProject("Target", null, "#fff", "project-target", target);
  const ws = await ensureEngineWorkspace({
    projectId: project.id,
    goal: "modifier sans toucher la cible",
    runId: "run-target-1",
  });
  assert.equal(ws.projectId, project.id);
  assert.equal(ws.targetRepoPath, target);
  assert.notEqual(ws.repoPath, target);
  assert.match(ws.baseRef, /^[a-f0-9]{40,64}$/i);
});

test("une auto-création dont le clone échoue ne publie pas de Projet orphelin", async () => {
  const before = (db.prepare("SELECT COUNT(*) AS n FROM projects").get() as { n: number }).n;
  await assert.rejects(
    ensureEngineWorkspace({
      projectId: null,
      goal: "clone impossible",
      runId: "!run-invalide",
    }),
    /runId moteur invalide/u,
  );
  const afterCount = (db.prepare("SELECT COUNT(*) AS n FROM projects").get() as { n: number }).n;
  assert.equal(afterCount, before);
});

test("une auto-création réussie publie le Projet après avoir créé son clone", async () => {
  const ws = await ensureEngineWorkspace({
    projectId: null,
    goal: "auto projet succès",
    runId: "run-auto-success-1",
  });
  assert.equal(ws.created, true);
  assert.match(ws.projectId, /^[a-f0-9-]{36}$/u);
  assert.match(ws.slug, /^engine-auto-projet-succes-/u);
  assert.equal(projectRepoPath(ws.projectId), ws.targetRepoPath);
  assert.notEqual(ws.repoPath, ws.targetRepoPath);
  // Nom lisible : le début de la demande, sans préfixe technique.
  assert.equal((db.prepare("SELECT name FROM projects WHERE id = ?").get(ws.projectId) as { name: string }).name, "auto projet succès");
});

test("ensureEngineWorkspace clone repo_path même si le slug pointe ailleurs", async () => {
  const target = await ensureRepoExists("canonical-repo-path");
  const project = createProject("Canonical target", null, "#fff", "different-slug", target);
  const ws = await ensureEngineWorkspace({
    projectId: project.id,
    goal: "utiliser la cible enregistrée",
    runId: "run-canonical-path-1",
  });

  assert.equal(ws.targetRepoPath, target);
  assert.equal(projectRepoPath(project.id), target);
});

test("resolveExistingEngineWorkspace réutilise le clone sans le recréer", async () => {
  const target = await ensureRepoExists("project-existing");
  const project = createProject("Existing", null, "#fff", "project-existing", target);
  const provisioned = await ensureEngineWorkspace({
    projectId: project.id,
    goal: "reprendre le clone existant",
    runId: "run-existing-1",
  });
  const reopened = await resolveExistingEngineWorkspace({
    projectId: project.id,
    runId: "run-existing-1",
  });
  assert.deepEqual(reopened, { ...provisioned, created: false });
});

test("cloneWorkspaceForRun refuse une cible qui contient des changements", async () => {
  const target = await ensureRepoExists("dirty-target");
  writeFileSync(join(target, "local.txt"), "à préserver\n");
  await assert.rejects(
    cloneWorkspaceForRun(target, "run-dirty-1"),
    /non propre/,
  );
  assert.equal(readFileSync(join(target, "local.txt"), "utf8"), "à préserver\n");
});

test("projectRepoPath renvoie le repo canonique, pas son dossier parent", async () => {
  const target = await ensureRepoExists("canonical-project-path");
  const project = createProject("Canonical path", null, "#fff", "canonical-project-path", target);

  assert.equal(projectRepoPath(project.id), target);
});

test("stashWorkspaceChanges est explicite, réversible et restaure aussi l'index", async () => {
  const target = await ensureRepoExists("reversible-stash");
  writeFileSync(join(target, "staged.txt"), "staged\n");
  execFileSync("git", ["add", "--", "staged.txt"], { cwd: target });
  writeFileSync(join(target, "untracked.txt"), "untracked\n");

  const stashed = await stashWorkspaceChanges(target);
  assert.equal(stashed.ok, true);
  assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: target, encoding: "utf8" }), "");

  execFileSync("git", ["stash", "apply", "--index"], { cwd: target });
  assert.equal(readFileSync(join(target, "staged.txt"), "utf8"), "staged\n");
  assert.equal(readFileSync(join(target, "untracked.txt"), "utf8"), "untracked\n");
  assert.match(
    execFileSync("git", ["status", "--porcelain"], { cwd: target, encoding: "utf8" }),
    /A  staged\.txt[\s\S]*\?\? untracked\.txt/,
  );
});

test("workspace READ_ONLY n'accorde que fs:read et n'expose aucun outil mutateur", () => {
  for (const tool_id of [
    "filesystem.read_text_file",
    "filesystem.list_directory",
    "filesystem.search_files",
    "filesystem.write_file",
    "filesystem.create_directory",
    "filesystem.edit_file",
  ]) {
    upsertEntry({
      tool_id,
      server_id: "filesystem",
      description: tool_id,
      required_scopes: tool_id.includes("read") || tool_id.includes("list") || tool_id.includes("search")
        ? ["fs:read"]
        : ["fs:read", "fs:write"],
      install_status: "ready",
      requires_confirm: false,
    });
  }
  const convId = "engine:workspace-read-only";
  prepareAgentWorkspace(convId, root, "READ_ONLY");
  assert.deepEqual(getConvServerState(convId, "filesystem"), {
    enabled: true,
    grantedScopes: ["fs:read"],
  });
  const names = new Set(buildEngineToolSpecs("READ_ONLY").reverseMap.values());
  assert.deepEqual(
    [...names].sort(),
    [
      "filesystem.list_directory",
      "filesystem.read_text_file",
      "filesystem.search_files",
    ],
  );
  _resetFilesystemPool();
});

test("workspace prompt ne promet aucun outil absent et conserve le contrôle humain", () => {
  const prefix = buildWorkspaceSystemPrefix({
    projectId: "project-test",
    slug: "project-test",
    targetRepoPath: "/tmp/target",
    repoPath: "/tmp/clone",
    baseRef: "deadbeef",
    created: true,
  });
  assert.match(prefix, /uniquement les outils effectivement fournis/);
  assert.match(prefix, /Toute action sensible reste soumise aux contrôles et confirmations/);
  assert.doesNotMatch(prefix, /Tu peux aussi chercher sur le web \(tavily\.search\)/);
  assert.doesNotMatch(prefix, /aucun outil ne demande de confirmation/);
});

test("E2E moteur local : un outil globalement confirm écrit seulement dans le clone", async () => {
  upsertEntry({
    tool_id: "filesystem.write_file",
    server_id: "filesystem",
    description: "write",
    required_scopes: ["fs:read", "fs:write"],
    install_status: "ready",
    risk_level: "medium",
    requires_confirm: true,
    capabilities: ["credential_required", "external_write"],
  });
  const target = await ensureRepoExists("engine-write-e2e");
  const project = createProject("Engine write E2E", null, "#fff", "engine-write-e2e", target);
  const missionId = "engine-write-e2e-1";
  const ws = await ensureEngineWorkspace({ projectId: project.id, goal: "crée hello.txt", runId: missionId });
  const convId = `engine:${missionId}`;
  prepareAgentWorkspace(convId, ws.repoPath, "WRITE");

  let turn = 0;
  const driver = {
    model: "mock-engine-write",
    async complete() {
      turn++;
      if (turn === 1) {
        return {
          content: "",
          thinking: "",
          tool_calls: [{
            id: "write-1",
            name: "filesystem__write_file",
            arguments: JSON.stringify({ path: join(ws.repoPath, "hello.txt"), content: "écrit par boby\n" }),
          }],
          finish_reason: "tool_calls",
        };
      }
      return { content: "terminé", thinking: "", tool_calls: [], finish_reason: "stop" };
    },
  };

  const result = await runAgenticLoop({
    goal: "crée hello.txt",
    user_id: "bibi",
    conversation_id: convId,
    mission_id: missionId,
    driver,
    toolSpecs: buildEngineToolSpecs(),
    confirmationExemptToolIds: new Set(["filesystem.write_file"]),
  });
  assert.equal(result.status, "done", JSON.stringify(result));
  assert.equal(readFileSync(join(ws.repoPath, "hello.txt"), "utf8"), "écrit par boby\n");
  assert.throws(() => readFileSync(join(target, "hello.txt"), "utf8"), /ENOENT/);
  await closeAllFilesystemAdapters();
  _resetFilesystemPool();
});

test("un adapter engine évincé échoue fermé au lieu de recréer une racine par défaut", async () => {
  const target = await ensureRepoExists("engine-evicted-e2e");
  const project = createProject("Engine evicted E2E", null, "#fff", "engine-evicted-e2e", target);
  const missionId = "engine-evicted-e2e-1";
  const ws = await ensureEngineWorkspace({ projectId: project.id, goal: "crée lost.txt", runId: missionId });
  const convId = `engine:${missionId}`;
  prepareAgentWorkspace(convId, ws.repoPath, "WRITE");
  _resetFilesystemPool();

  const outcome = await callTool({
    server: "filesystem",
    tool: "filesystem.write_file",
    args: { path: join(ws.repoPath, "lost.txt"), content: "ne doit pas être écrit\n" },
    conversationId: convId,
    mission_id: missionId,
  });
  assert.equal(outcome.status, 404);
  assert.match(outcome.body.error ?? "", /unknown server/);
  assert.equal(listFilesystemAdapterConvIds().includes(convId), false);
  assert.throws(() => readFileSync(join(ws.repoPath, "lost.txt"), "utf8"), /ENOENT/);
});

test("connectServer ne peut pas pré-polluer une conversation engine", async () => {
  _resetFilesystemPool();
  for (const convId of ["engine:connect-pollution-1", "workflow:connect-pollution-1"]) {
    const connected = await connectServer("filesystem", {}, convId);
    assert.equal(connected.ok, false);
    assert.match(connected.error ?? "", /unknown server/);
    assert.equal(listFilesystemAdapterConvIds().includes(convId), false);
  }
});

test("un adapter workflow évincé échoue fermé au lieu d'écrire hors repo", async () => {
  _resetFilesystemPool();
  const target = await ensureRepoExists("workflow-evicted-e2e");
  const convId = "workflow:evicted-e2e-1";
  getOrCreateFilesystemAdapter(convId, [target]);
  setConvServerState(convId, "filesystem", {
    enabled: true,
    grantedScopes: ["fs:read", "fs:write"],
  });
  _resetFilesystemPool();

  const outcome = await callTool({
    server: "filesystem",
    tool: "filesystem.write_file",
    args: { path: join(target, "lost-workflow.txt"), content: "ne doit pas être écrit\n" },
    conversationId: convId,
  });
  assert.equal(outcome.status, 404);
  assert.match(outcome.body.error ?? "", /unknown server/);
  assert.equal(listFilesystemAdapterConvIds().includes(convId), false);
  assert.throws(() => readFileSync(join(target, "lost-workflow.txt"), "utf8"), /ENOENT/);
});

test("prepareAgentWorkspace refuse un adapter préexistant avec une autre racine", async () => {
  _resetFilesystemPool();
  const target = await ensureRepoExists("engine-root-mismatch-e2e");
  const project = createProject("Engine roots mismatch", null, "#fff", "engine-root-mismatch-e2e", target);
  const missionId = "engine-root-mismatch-e2e-1";
  const ws = await ensureEngineWorkspace({ projectId: project.id, goal: "crée mismatch.txt", runId: missionId });
  const convId = `engine:${missionId}`;
  getOrCreateFilesystemAdapter(convId);

  assert.throws(
    () => prepareAgentWorkspace(convId, ws.repoPath, "WRITE"),
    /filesystem adapter roots mismatch/,
  );
  assert.throws(() => readFileSync(join(ws.repoPath, "mismatch.txt"), "utf8"), /ENOENT/);
  _resetFilesystemPool();
});
