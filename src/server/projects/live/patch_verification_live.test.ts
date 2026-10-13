import { strict as assert } from "node:assert";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { after, test } from "node:test";

assert.equal(process.env.NODE_ENV, "test");
assert.match(process.env.DOCKER_HOST ?? "", /^unix:\/\/\/run\/user\/\d+\/boby-build-test\//);
const root = realpathSync(mkdtempSync(join(tmpdir(), "boby-patch-proof-live-")));
Object.assign(process.env, {
  BOBY_DATA_ROOT: root, BOBY_PROJECTS_ROOT: join(root, "projects"), BOBY_DB_PATH: join(root, "state.sqlite"),
  BOBY_AUDIT_JSONL_PATH: join(root, "audit.jsonl"), BOBY_KEYCHAIN_FILE: join(root, "keychain.json"),
  BOBY_SANDBOX_ACTIVE: "true", BOBY_TEST_WORKSPACE_SANDBOX: "1",
});
mkdirSync(process.env.BOBY_PROJECTS_ROOT!, { mode: 0o700 });
const { db, createProject, decidePatchProposal, getPatchProposal, createConversation, setSetting } = await import("../../db.ts");
const { runObservedVerify } = await import("../../continuity/test_helpers/observed-verify.ts");
const { createVerifiedPatchProposal, assertPatchVerification } = await import("../patch_verification.ts");
const { collectTrustedWorkspaceDiff } = await import("../../jobs/deploy.ts");
const { ensureRepoExists, getRepoHead } = await import("../workspace.ts");
const { applyPatchProposal } = await import("../apply.ts");
const { runEngine } = await import("../../engine/run_engine.ts");
const { initializeSandboxLifecycleRuntime, releaseSandboxLifecycleRuntimeLock, probeSandboxLifecycleResidues } = await import("../../jobs/sandbox_lifecycle.ts");
after(() => { db.close(); rmSync(root, { recursive: true, force: true }); });

test("real isolated verification creates a content-bound receipt, atomically and durably", async () => {
  const target = await ensureRepoExists("verified-patch");
  let repo = target;
  const project = createProject("Verified patch", null, undefined, "verified-patch", target);
  const git = (args: string[]) => execFileSync("/usr/bin/git", args, { cwd: repo, encoding: "utf8",
    env: { PATH: "/usr/bin:/bin", HOME: root, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } });
  git(["config", "core.ignoreCase", "false"]);
  writeFileSync(join(repo, "package.json"), JSON.stringify({ scripts: { test: "node check.mjs" } }));
  writeFileSync(join(repo, "check.mjs"), 'import assert from "node:assert/strict";import {readFileSync} from "node:fs";assert.equal(readFileSync("value.txt","utf8"),"after\\n");console.log("PATCH_INPUT_TESTED");\n');
  writeFileSync(join(repo, "value.txt"), "before\n");
  git(["add", "-A"]); git(["-c", "user.name=Fixture", "-c", "user.email=fixture@invalid", "-c", "commit.gpgSign=false", "-c", "core.hooksPath=/dev/null", "commit", "-qm", "base"]);
  const baseRef = (await getRepoHead(repo))!;
  const workspace = join(process.env.BOBY_PROJECTS_ROOT!, "verified-workspace");
  git(["clone", "--no-hardlinks", "--quiet", target, workspace]);
  repo = workspace; git(["config", "core.ignoreCase", "false"]);
  writeFileSync(join(repo, "value.txt"), "after\n");
  const result = await runObservedVerify(repo);
  assert.equal(result.ran, true, result.summary); assert.equal(result.ok, true, result.summary);
  assert.equal(result.isolated, true); assert.match(result.stdout, /PATCH_INPUT_TESTED/);
  const proposal = { projectId: project.id, title: "Real verified patch", baseRef, diffText: collectTrustedWorkspaceDiff(repo, baseRef) };
  const input = { proposal, workspacePath: repo, engineRunId: "live-fixture", result };
  assert.throws(() => createVerifiedPatchProposal({ ...input, result: JSON.parse(JSON.stringify(result)) }), /authentique/);
  assert.throws(() => createVerifiedPatchProposal({ ...input, engineRunId: "" }), /résultat réel/);
  assert.throws(() => createVerifiedPatchProposal({ ...input, proposal: { ...proposal, baseRef: "bad-ref" } }), /résultat réel/);
  assert.throws(() => createVerifiedPatchProposal({ ...input, workspacePath: root }), /résultat réel/);
  assert.throws(() => createVerifiedPatchProposal({ ...input, proposal: { ...proposal, diffText: proposal.diffText + "altered" } }), /contenu ou diff modifié/);
  // Register the actual editor routes, as app startup does, before editor provenance.
  const { default: Fastify } = await import("fastify");
  const { registerProjectEditorRoutes } = await import("../../editor/project_routes.ts");
  const schemaApp = Fastify(); registerProjectEditorRoutes(schemaApp); await schemaApp.close();
  assert.throws(() => createVerifiedPatchProposal({ ...input, editorSource: { id: "missing-editor-source", diffSha256: "0".repeat(64) } }), /proposition de l’éditeur/);
  const before = db.prepare("SELECT count(*) AS n FROM patch_proposals").get();
  db.exec("CREATE TRIGGER fixture_refuse_patch_proof BEFORE INSERT ON audit_events WHEN NEW.kind='patch.verification.recorded' BEGIN SELECT RAISE(ABORT,'fixture audit unavailable'); END");
  assert.throws(() => createVerifiedPatchProposal(input), /fixture audit unavailable/);
  assert.deepEqual(db.prepare("SELECT count(*) AS n FROM patch_proposals").get(), before);
  assert.equal((db.prepare("SELECT count(*) AS n FROM patch_verification_receipts").get() as {n:number}).n, 0);
  db.exec("DROP TRIGGER fixture_refuse_patch_proof");
  const patch = createVerifiedPatchProposal(input);
  assert.equal(patch.verification, "verified");
  assert.throws(() => assertPatchVerification(patch), /preuve de vérification/);
  decidePatchProposal(patch.id, "approved", null);
  assert.doesNotThrow(() => assertPatchVerification(getPatchProposal(patch.id)!));
  const child = spawnSync(process.execPath, ["--input-type=module", "-e",
    'const {assertPatchVerification}=await import(process.argv[1]);const {getPatchProposal,db}=await import(process.argv[2]);assertPatchVerification(getPatchProposal(process.argv[3]));db.close();',
    new URL("../patch_verification.ts", import.meta.url).href, new URL("../../db.ts", import.meta.url).href, patch.id],
    { env: process.env, encoding: "utf8", timeout: 20_000 });
  assert.equal(child.status, 0, child.stderr);
  // The model response is a fixture; verification, diff collection, engine
  // delivery and receipt creation use their real production implementations.
  const runtime = { journalRoot: join(root, "sandbox-runtime"), keyRoot: join(root, "sandbox-gw-tmp"), resultRoot: join(root, "sandbox-results") };
  const variables = { BOBY_SANDBOX_RUNTIME_DIR: runtime.journalRoot, BOBY_SANDBOX_GATEWAY_KEY_DIR: runtime.keyRoot, BOBY_SANDBOX_RESULT_DIR: runtime.resultRoot };
  const saved = Object.fromEntries(Object.keys(variables).map(key => [key, process.env[key]]));
  for (const [key, path] of Object.entries(variables)) { mkdirSync(path, { mode: 0o700 }); process.env[key] = path; }
  try {
    const boot = await initializeSandboxLifecycleRuntime(runtime);
    assert.equal(boot.clean, true, boot.reason);
    setSetting("engine.plan_approval.enabled", "false"); setSetting("engine.review.enabled", "false");
    const conversation = createConversation("Real engine proof", "projet", null);
    const run = await runEngine({
      goal: "Deliver the tested patch", conversationId: conversation.id, emit: () => undefined,
      driver: { model: "fixture-no-provider", complete: async () => ({ content: "done", thinking: "", tool_calls: [], finish_reason: "stop" }) },
      workspaceProvider: async () => ({ projectId: project.id, slug: "verified-patch", repoPath: repo, targetRepoPath: target, baseRef, created: false }),
      workspacePreflight: async () => ({ clean: true, entries: [], summary: "fixture" }),
    });
    assert.equal(run.status, "done", run.error ?? ""); assert.ok(run.patch_proposal_id);
    const delivered = getPatchProposal(run.patch_proposal_id)!;
    assert.equal(delivered.verification, "verified");
    const receipt = db.prepare("SELECT engine_run_id FROM patch_verification_receipts WHERE patch_id=?").get(delivered.id) as { engine_run_id: string };
    assert.equal(receipt.engine_run_id, run.id);
    decidePatchProposal(delivered.id, "approved", null);
    assert.doesNotThrow(() => assertPatchVerification(getPatchProposal(delivered.id)!));
  } finally {
    const residue = probeSandboxLifecycleResidues(runtime);
    await releaseSandboxLifecycleRuntimeLock();
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    assert.equal(residue.clean, true, residue.reason);
  }
  writeFileSync(join(repo, "value.txt"), "changed after verification\n");
  assert.throws(() => createVerifiedPatchProposal(input), /contenu ou diff modifié/);
  const failed = await runObservedVerify(repo);
  assert.equal(failed.ran, true); assert.equal(failed.ok, false);
  assert.throws(() => createVerifiedPatchProposal({ ...input, result: failed }), /résultat réel/);
  writeFileSync(join(repo, "package.json"), "{}");
  const noTests = await runObservedVerify(repo);
  assert.equal(noTests.ran, false);
  assert.throws(() => createVerifiedPatchProposal({ ...input, result: noTests }), /résultat réel/);
  assert.equal(await getRepoHead(target), baseRef, "verification never commits the target repository");
  assert.equal(readFileSync(join(target, "value.txt"), "utf8"), "before\n");
  for (const [key, path] of Object.entries(variables)) process.env[key] = path;
  try {
    const boot = await initializeSandboxLifecycleRuntime(runtime);
    assert.equal(boot.clean, true, boot.reason);
    const approved = getPatchProposal(patch.id)!;
    const applied = await applyPatchProposal({ project, patch: approved, actor: "fixture-human" });
    assert.equal(applied.applied, true);
    assert.equal(await getRepoHead(target), applied.commitSha);
    assert.notEqual(applied.commitSha, baseRef);
    assert.equal(readFileSync(join(target, "value.txt"), "utf8"), "after\n");
    await assert.rejects(applyPatchProposal({ project, patch: approved }), /base_ref mismatch/);
  } finally {
    const residue = probeSandboxLifecycleResidues(runtime);
    await releaseSandboxLifecycleRuntimeLock();
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    assert.equal(residue.clean, true, residue.reason);
  }
});

test("manual editor proposal is tested in Docker before a linked copy can be approved and applied", async () => {
  const { default: Fastify } = await import("fastify");
  const { registerProjectEditorRoutes } = await import("../../editor/project_routes.ts");
  const target = await ensureRepoExists("manual-patch");
  const project = createProject("Manual patch", null, undefined, "manual-patch", target);
  const git = (args: string[]) => execFileSync("/usr/bin/git", args, { cwd: target, encoding: "utf8", env: { PATH: "/usr/bin:/bin", HOME: root, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } });
  git(["config", "core.ignoreCase", "false"]);
  writeFileSync(join(target, "package.json"), JSON.stringify({ scripts: { test: "node check.mjs" } }));
  writeFileSync(join(target, "check.mjs"), 'import assert from "node:assert/strict";import{readFileSync}from"node:fs";assert.equal(readFileSync("value.txt","utf8"),"after\\n");console.log("MANUAL_PATCH_TESTED");');
  writeFileSync(join(target, "value.txt"), "before\n");
  git(["add", "-A"]); git(["-c", "user.name=Fixture", "-c", "user.email=fixture@invalid", "-c", "commit.gpgSign=false", "-c", "core.hooksPath=/dev/null", "commit", "-qm", "base"]);
  const baseRef = (await getRepoHead(target))!;
  const app = Fastify(); registerProjectEditorRoutes(app);
  const route = `/api/projects/${project.id}/editor`;
  const post = (url: string, payload: Record<string, unknown> = {}) => app.inject({ method: "POST", url, payload });
  const draft = async (content: string) => {
    const opened = (await app.inject({ method: "GET", url: route + "/file?path=value.txt" })).json();
    assert.equal((await post(route + "/file", { ...opened, content })).statusCode, 200);
    const proposed = await post(route + "/proposals"); assert.equal(proposed.statusCode, 201, proposed.body);
    return proposed.json().patch;
  };
  const original = await draft("after\n");
  const verify = route + `/proposals/${original.id}/verify`;
  // Even on a valid proposal a client must never supply a command, success or bypass.
  assert.equal((await post(verify, { command: "host command", verified: true })).statusCode, 400);
  const manualRoot = join(root, "manual"); mkdirSync(manualRoot, { mode: 0o700 });
  const runtime = { journalRoot: join(manualRoot, "sandbox-runtime"), keyRoot: join(manualRoot, "sandbox-gw-tmp"), resultRoot: join(manualRoot, "sandbox-results") };
  const variables = { BOBY_SANDBOX_RUNTIME_DIR: runtime.journalRoot, BOBY_SANDBOX_GATEWAY_KEY_DIR: runtime.keyRoot, BOBY_SANDBOX_RESULT_DIR: runtime.resultRoot };
  const saved = Object.fromEntries(Object.keys(variables).map(key => [key, process.env[key]]));
  for (const [key, path] of Object.entries(variables)) { mkdirSync(path, { mode: 0o700 }); process.env[key] = path; }
  try {
    assert.equal((await initializeSandboxLifecycleRuntime(runtime)).clean, true);
    const response = await post(verify); assert.equal(response.statusCode, 200, response.body);
    const checked = response.json(); assert.equal(checked.applied, false); assert.equal(checked.patch.status, "pending");
    assert.equal(checked.patch.verification, "verified"); assert.notEqual(checked.patch.id, original.id);
    assert.match(checked.verification.summary, /MANUAL_PATCH_TESTED/);
    assert.equal(readFileSync(join(target, "value.txt"), "utf8"), "before\n"); assert.equal(await getRepoHead(target), baseRef);
    const repeat = await post(verify); assert.equal(repeat.statusCode, 200, repeat.body); assert.equal(repeat.json().patch.id, checked.patch.id);
    const history = (await app.inject({ method: "GET", url: route + "/proposals" })).json().proposals;
    assert.equal(history.find((p: {id:string}) => p.id === original.id).verified_patch_id, checked.patch.id);
    // A failing manual change cannot acquire a verified replacement or a receipt.
    const bad = await draft("bad\n");
    const failed = await post(route + `/proposals/${bad.id}/verify`); assert.equal(failed.statusCode, 409, failed.body);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM editor_verified_proposals WHERE source_patch_id=?").get(bad.id) as {n:number}).n, 0);
    assert.equal(readFileSync(join(target, "value.txt"), "utf8"), "before\n");
    decidePatchProposal(bad.id, "rejected", "fixture decision");
    assert.equal((await post(route + `/proposals/${bad.id}/verify`)).statusCode, 409);
    const other = createProject("Foreign editor", null);
    assert.equal((await post(`/api/projects/${other.id}/editor/proposals/${original.id}/verify`)).statusCode, 409);
    // Refuse persisted proposal corruption through real Git, without minting a receipt.
    const corrupt = await draft("after\n");
    const corruptDiff = corrupt.diff_text.replace("-before\n", "-not-the-base\n");
    assert.notEqual(corruptDiff, corrupt.diff_text);
    db.prepare("UPDATE patch_proposals SET diff_text=? WHERE id=?").run(corruptDiff, corrupt.id);
    db.prepare("UPDATE project_editor_proposals SET snapshot_sha256=? WHERE patch_id=?").run(createHash("sha256").update(corruptDiff).digest("hex"), corrupt.id);
    const refused = await post(route + `/proposals/${corrupt.id}/verify`);
    assert.equal(refused.statusCode, 409, refused.body); assert.match(refused.body, /préparée/);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM editor_verified_proposals WHERE source_patch_id=?").get(corrupt.id) as {n:number}).n, 0);
    assert.equal(readFileSync(join(target, "value.txt"), "utf8"), "before\n");
    // A separate pending proposal must become stale after the approved copy is applied.
    const stale = await draft("after\n");
    decidePatchProposal(original.id, "approved", null);
    await assert.rejects(applyPatchProposal({ project, patch: getPatchProposal(original.id)! }), /preuve de vérification/);
    decidePatchProposal(checked.patch.id, "approved", null);
    const applied = await applyPatchProposal({ project, patch: getPatchProposal(checked.patch.id)! });
    assert.equal(applied.applied, true); assert.equal(readFileSync(join(target, "value.txt"), "utf8"), "after\n");
    assert.equal(await getRepoHead(target), applied.commitSha);
    const staleResult = await post(route + `/proposals/${stale.id}/verify`);
    assert.equal(staleResult.statusCode, 409, staleResult.body); assert.match(staleResult.body, /changé depuis/);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM editor_verified_proposals WHERE source_patch_id=?").get(stale.id) as {n:number}).n, 0);
    assert.equal(await getRepoHead(target), applied.commitSha);
    // A repository without verification commands must never acquire a verified copy.
    const noChecksTarget = await ensureRepoExists("manual-no-checks");
    const noChecksProject = createProject("Manual without checks", null, undefined, "manual-no-checks", noChecksTarget);
    const noChecksGit = (args: string[]) => execFileSync("/usr/bin/git", args, { cwd: noChecksTarget, encoding: "utf8", env: { PATH: "/usr/bin:/bin", HOME: root, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } });
    writeFileSync(join(noChecksTarget, "package.json"), "{}");
    writeFileSync(join(noChecksTarget, "value.txt"), "before\n");
    noChecksGit(["add", "-A"]); noChecksGit(["-c", "user.name=Fixture", "-c", "user.email=fixture@invalid", "-c", "commit.gpgSign=false", "-c", "core.hooksPath=/dev/null", "commit", "-qm", "base"]);
    const noChecksBase = await getRepoHead(noChecksTarget);
    const noChecksRoute = `/api/projects/${noChecksProject.id}/editor`;
    const noChecksOpened = await app.inject({ method: "GET", url: noChecksRoute + "/file?path=value.txt" });
    assert.equal(noChecksOpened.statusCode, 200);
    assert.equal((await post(noChecksRoute + "/file", { ...noChecksOpened.json(), content: "after\n" })).statusCode, 200);
    const noChecksResponse = await post(noChecksRoute + "/proposals"); assert.equal(noChecksResponse.statusCode, 201);
    const noChecksPatch = noChecksResponse.json().patch;
    const noChecksVerify = await post(noChecksRoute + `/proposals/${noChecksPatch.id}/verify`);
    assert.equal(noChecksVerify.statusCode, 409, noChecksVerify.body);
    assert.match(noChecksVerify.body, /Aucune commande de test, build ou lint détectée/);
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM editor_verified_proposals WHERE source_patch_id=?").get(noChecksPatch.id) as {n:number}).n, 0);
    assert.equal(getPatchProposal(noChecksPatch.id)!.verification, "unverified");
    assert.equal(getPatchProposal(noChecksPatch.id)!.status, "pending");
    assert.equal(await getRepoHead(noChecksTarget), noChecksBase);
    assert.equal(readFileSync(join(noChecksTarget, "value.txt"), "utf8"), "before\n");
    console.log("MANUAL_EDITOR_DOCKER_VERIFY_APPROVE_GIT_APPLY_PASS");
  } finally {
    const residues = probeSandboxLifecycleResidues(runtime); await releaseSandboxLifecycleRuntimeLock();
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    assert.equal(residues.clean, true, residues.reason); await app.close();
  }
});
