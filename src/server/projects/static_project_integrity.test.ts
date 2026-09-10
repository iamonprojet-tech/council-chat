import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { after, mock, test } from "node:test";

if (typeof mock.module !== "function") {
  test("intégrité de la préparation avec mutations concurrentes injectées", () => {
    const child = spawnSync(process.execPath, ["--experimental-test-module-mocks", "--test", "--test-reporter=tap", import.meta.filename], {
      env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "test", NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE },
      encoding: "utf8", timeout: 15000,
    });
    assert.equal(child.status, 0, child.stdout + child.stderr);
    assert.match(child.stdout, /# fail 0\b/); assert.match(child.stdout, /# skipped 0\b/);
  });
} else {
  const root = mkdtempSync(join(tmpdir(), "boby-static-integrity-"));
  process.env.BOBY_DATA_ROOT = root; process.env.BOBY_DB_PATH = join(root, "db.sqlite");
  process.env.BOBY_PROJECTS_ROOT = join(root, "projects"); process.env.NODE_ENV = "test";
  const workspace = await import("./workspace.ts");
  let mutation: "index" | "commit" | "worktree" | "blob" | "identity" | "none" = "index";
  mock.module("./workspace.ts", { namedExports: { ...workspace,
    runWorkspaceBootstrapGit: async (repo: string, args: string[]) => {
      if (args[0] !== "commit") {
        const result = await workspace.runWorkspaceBootstrapGit(repo, args);
        if (args[0] === "show" && mutation === "blob") return { ...result, stdout: "octets différents" };
        if (args[0] === "rev-parse" && mutation === "identity") return { ...result, stdout: "identité invalide" };
        return result;
      }
      if (mutation === "index") {
        writeFileSync(join(repo, "manuel.txt"), "travail concurrent à conserver");
        await workspace.runWorkspaceBootstrapGit(repo, ["add", "--", "manuel.txt"]);
      }
      const result = await workspace.runWorkspaceBootstrapGit(repo, args);
      if (mutation === "commit") {
        writeFileSync(join(repo, "manuel.txt"), "arbre concurrent");
        await workspace.runWorkspaceBootstrapGit(repo, ["add", "--", "manuel.txt"]);
        await workspace.runWorkspaceBootstrapGit(repo, ["commit", "--amend", "--no-edit", "-q"]);
      }
      if (mutation === "worktree") writeFileSync(join(repo, "index.html"), "modification concurrente à conserver");
      return result;
    },
  } });
  const { prepareStaticProject } = await import("./static_project.ts");
  const { db, getProjectBySlug, listAuditEvents } = await import("../db.ts");
  after(() => { mock.restoreAll(); db.close(); rmSync(root, { recursive: true, force: true }); });
  const request = (name: string) => ({ user_id: "bibi", template_id: "web-vitrine", name, inputs: { description: "Site" } });

  test("un fichier indexé juste avant commit reste hors du commit natif et est conservé", async () => {
    mutation = "index";
    const result = await prepareStaticProject(request("Index concurrent"));
    assert.equal(result.ok, false); assert.match(result.error!, /changé pendant/);
    const p = getProjectBySlug("index-concurrent")!; assert.equal(p.status, "failed");
    const git = (args: string[]) => workspace.runWorkspaceBootstrapGit(p.repo_path!, args);
    assert.equal((await git(["ls-tree", "-r", "--name-only", "HEAD"])).stdout, "build.mjs\nindex.html\npackage.json\nstyles.css\n");
    assert.equal((await git(["status", "--porcelain=v1"])).stdout, "A  manuel.txt\n");
    assert.equal(readFileSync(join(p.repo_path!, "manuel.txt"), "utf8"), "travail concurrent à conserver");
    assert.equal(listAuditEvents(20).some(e => e.kind === "project.static.prepared" && e.payload.projectId === p.id), false);
  });

  test("un arbre de commit remplacé après création empêche la publication du site", async () => {
    mutation = "commit";
    const result = await prepareStaticProject(request("Arbre concurrent"));
    assert.equal(result.ok, false); assert.match(result.error!, /version initiale.*hors recette/);
    const p = getProjectBySlug("arbre-concurrent")!; assert.equal(p.status, "failed");
    assert.equal(readFileSync(join(p.repo_path!, "manuel.txt"), "utf8"), "arbre concurrent");
    assert.equal(listAuditEvents(20).some(e => e.kind === "project.static.prepared" && e.payload.projectId === p.id), false);
  });

  test("une divergence du blob, du fichier ou de l'identité Git empêche le succès", async () => {
    for (const kind of ["worktree", "blob", "identity"] as const) {
      mutation = kind;
      const result = await prepareStaticProject(request(`Divergence ${kind}`));
      assert.equal(result.ok, false); assert.match(result.error!, kind === "identity" ? /Version initiale/ : /sources versionnées diffèrent/);
      const p = getProjectBySlug(`divergence-${kind}`)!; assert.equal(p.status, "failed");
      if (kind === "worktree") assert.equal(readFileSync(join(p.repo_path!, "index.html"), "utf8"), "modification concurrente à conserver");
      assert.equal(listAuditEvents(30).some(e => e.kind === "project.static.prepared" && e.payload.projectId === p.id), false);
    }
  });

  test("une lecture incohérente après écriture ne publie pas la préparation", async () => {
    mutation = "none"; const original = fs.readFileSync; let injected = false;
    const altered = mock.method(fs, "readFileSync", (...args: Parameters<typeof fs.readFileSync>) => {
      const result = Reflect.apply(original, fs, args);
      if (!injected && String(args[0]).endsWith("/lecture-incoherente/repo/index.html")) {
        injected = true; return Buffer.from("lecture différente");
      }
      return result;
    });
    syncBuiltinESMExports();
    let result;
    try { result = await prepareStaticProject(request("Lecture incoherente")); }
    finally { altered.mock.restore(); syncBuiltinESMExports(); }
    assert.equal(injected, true); assert.equal(result.ok, false); assert.match(result.error!, /fichier non confirmée/);
    const p = getProjectBySlug("lecture-incoherente")!; assert.equal(p.status, "failed");
    assert.match(readFileSync(join(p.repo_path!, "index.html"), "utf8"), /Lecture incoherente/);
    assert.equal(listAuditEvents(30).some(e => e.kind === "project.static.prepared" && e.payload.projectId === p.id), false);
  });
}
