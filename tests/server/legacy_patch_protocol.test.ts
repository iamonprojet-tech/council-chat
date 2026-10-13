// Contrat HTTP B ; application remplacée par un compteur, aucune cage ni preuve Git.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, mock, test } from "node:test";

if (typeof mock.module !== "function") {
  test("garde HTTP legacy dans un processus aux dépendances simulées", () => {
    const child = spawnSync(process.execPath, ["--experimental-test-module-mocks", "--test", "--test-timeout=30000", "--test-reporter=tap", import.meta.filename], {
      env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "test", NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE },
      encoding: "utf8", timeout: 35000, maxBuffer: 2 * 1024 * 1024,
    });
    assert.equal(child.status, 0, child.stdout + child.stderr);
    assert.match(child.stdout, /# fail 0\b/); assert.match(child.stdout, /# skipped 0\b/);
  });
} else {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "boby-legacy-patch-")));
  const repo = join(root, "projects", "site"); mkdirSync(repo, { recursive: true });
  writeFileSync(join(repo, "index.html"), "<h1>Source conservée</h1>\n");
  Object.assign(process.env, { NODE_ENV: "test", BOBY_DATA_ROOT: join(root, "data"),
    BOBY_PROJECTS_ROOT: join(root, "projects"), BOBY_DB_PATH: join(root, "test.sqlite"),
    BOBY_KEYCHAIN_FILE: join(root, "keychain.json"), BOBY_AUDIT_JSONL_PATH: join(root, "audit.jsonl") });
  const originalApply = await import("../../src/server/projects/apply.ts");
  const applyCalls: string[] = [];
  mock.module("../../src/server/projects/apply.ts", { namedExports: { ...originalApply,
    applyPatchProposal: async (input: Parameters<typeof originalApply.applyPatchProposal>[0]) => {
      applyCalls.push(input.patch.id);
      return { applied: true, commitSha: "b".repeat(40), baseRef: "a".repeat(40) };
    },
  } });
  const { buildApp, SESSION_COOKIE, SESSION_TTL } = await import("../../src/server/app.ts");
  const { db, createAuthSession, createProject, createPatchProposal, decidePatchProposal } = await import("../../src/server/db.ts");
  const { closeAllFilesystemAdapters } = await import("../../src/server/mcp/gateway/state.ts");
  const { app } = await buildApp({ port: 0, labIsolated: true });
  after(async () => {
    try { await app.close(); await closeAllFilesystemAdapters(); }
    finally { mock.restoreAll(); db.close(); rmSync(root, { recursive: true, force: true }); }
  });
  await app.ready();
  const cookie = `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}`;
  const project = createProject("Site", repo, undefined, "legacy-site", repo);
  const patch = createPatchProposal({ projectId: project.id, title: "Changement approuvé", diffText: "diff témoin\n", baseRef: "a".repeat(40) });
  decidePatchProposal(patch.id, "approved", null);
  const hasTable = () => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='patch_applications'").get());
  // auth_sessions évolue pendant l'authentification ; comparer les objets métier.
  const businessSnapshot = () => JSON.stringify({
    project: db.prepare("SELECT * FROM projects WHERE id=?").get(project.id),
    patch: db.prepare("SELECT * FROM patch_proposals WHERE id=?").get(patch.id),
    receipts: hasTable() ? db.prepare("SELECT * FROM patch_applications ORDER BY id").all() : null,
    applicationAudit: db.prepare("SELECT * FROM audit_events WHERE kind='patch.applied' ORDER BY rowid").all(),
    source: readFileSync(join(repo, "index.html"), "utf8"),
  });
  const post = (payload: Record<string, unknown> | undefined, authenticated = true) => app.inject({
    method: "POST", url: `/api/patches/${patch.id}/apply`, payload, headers: authenticated ? { cookie } : {},
  });
  const expectRefusal = async (payload: Record<string, unknown>, authenticated = true) => {
    const calls = applyCalls.length, before = businessSnapshot(); const response = await post(payload, authenticated);
    assert.equal(response.statusCode, authenticated ? 409 : 401, response.body);
    if (authenticated) assert.equal(response.json().code, "PATCH_PROTOCOL_REQUIRES_NEWER_VERSION");
    assert.equal(applyCalls.length, calls); assert.equal(businessSnapshot(), before);
  };
  const expectLegacyPass = async (bodyless = false) => {
    const calls = applyCalls.length, response = await post(bodyless ? undefined : {});
    assert.equal(response.statusCode, 200, response.body); assert.equal(response.json().commitSha, "b".repeat(40));
    assert.equal(applyCalls.length, calls + 1); assert.equal(applyCalls.at(-1), patch.id);
  };
  test("B refuse tout marqueur C, même false/null, et tout apply après un reçu opaque", async () => {
    assert.equal(hasTable(), false); await expectRefusal({}, false); await expectRefusal({ reconcileOnly: true }, false);
    await expectLegacyPass(true);
    for (const field of ["reconcileOnly", "expectedPreviousApplicationId"]) {
      for (const value of [false, true, null, "", "tentative", 0, {}, []]) await expectRefusal({ [field]: value });
    }
    await expectRefusal({ reconcileOnly: false, expectedPreviousApplicationId: null });
    // Création après app.ready : aucun cache d'une absence constatée au boot.
    db.exec("CREATE TABLE patch_applications (id TEXT PRIMARY KEY, state TEXT NOT NULL)");
    await expectLegacyPass();
    for (const state of ["preparing", "prepared", "recovery_required", "applied", "failed", "cancelled"]) {
      db.prepare("INSERT INTO patch_applications(id,state) VALUES(?,?)").run("recu-autre-projet", state);
      await expectRefusal({}); await expectRefusal({ reconcileOnly: false }); await expectRefusal({}, false);
      db.prepare("DELETE FROM patch_applications WHERE id=?").run("recu-autre-projet");
    }
    await expectLegacyPass(); assert.equal(applyCalls.length, 3);
  });
}
