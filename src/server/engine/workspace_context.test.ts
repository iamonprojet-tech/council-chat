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
const { getConvServerState, _resetFilesystemPool } = await import("../mcp/gateway/state.ts");
const { upsertEntry } = await import("../mcp/gateway/tools_registry.ts");
const {
  ensureEngineWorkspace,
  cloneWorkspaceForRun,
  resolveExistingEngineWorkspace,
  buildEngineToolSpecs,
  prepareAgentWorkspace,
} = await import("./workspace_context.ts");

after(() => {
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
