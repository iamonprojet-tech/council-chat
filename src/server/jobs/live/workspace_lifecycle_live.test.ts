// Chemin workspace réel sur le daemon éphémère autorisé par test-all.
// Qualification technique de la cage ; aucun fournisseur ni raccordement prod.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import {
  getSandboxLifecycleActiveCount,
  getSandboxLifecycleState,
  initializeSandboxLifecycleRuntime,
  releaseSandboxLifecycleRuntimeLock,
  sandboxDockerDaemonBoundaryFromEnv,
} from "../sandbox_lifecycle.ts";
import { commitAll, DOCKER_BIN, LIVE, liveFixture, type LiveFixture } from "./test_helpers/live_cage.ts";

let fx: LiveFixture;
let workspace: typeof import("../../projects/workspace-sandbox.ts");
let verify: typeof import("../../engine/verify_step.ts");

function docker(args: string[]) {
  const result = spawnSync(DOCKER_BIN, args, {
    encoding: "utf8", timeout: 20_000,
    env: { PATH: process.env.PATH, DOCKER_HOST: process.env.DOCKER_HOST },
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function cleanRuntime() {
  assert.equal(getSandboxLifecycleActiveCount(), 0);
  assert.equal(getSandboxLifecycleState(), "ready");
  assert.equal(docker(["ps", "-aq", "--filter", "label=boby.sandbox.managed=1"]), "");
  assert.equal(existsSync(join(process.env.BOBY_SANDBOX_RESULT_DIR!, "active")), false);
}

before(async () => {
  if (!LIVE) return;
  assert.equal(process.env.NODE_ENV, "test");
  sandboxDockerDaemonBoundaryFromEnv().readEpoch();
  fx = liveFixture();
  process.env.BOBY_PROJECTS_ROOT = fx.root;
  process.env.BOBY_SANDBOX_ACTIVE = "true";
  process.env.BOBY_TEST_WORKSPACE_SANDBOX = "1";
  process.env.BOBY_SANDBOX_TEST_DOCKER_HOST = process.env.DOCKER_HOST;
  workspace = await import("../../projects/workspace-sandbox.ts");
  verify = await import("../../engine/verify_step.ts");
  const boot = await initializeSandboxLifecycleRuntime({
    dockerBin: DOCKER_BIN,
    journalRoot: process.env.BOBY_SANDBOX_RUNTIME_DIR!,
    keyRoot: process.env.BOBY_SANDBOX_GATEWAY_KEY_DIR!,
    resultRoot: process.env.BOBY_SANDBOX_RESULT_DIR!,
  });
  assert.equal(boot.clean, true, boot.reason);
  assert.equal(workspace.workspaceSandboxUnreadyReason(), null);
});

after(async () => {
  await releaseSandboxLifecycleRuntimeLock();
  fx?.cleanup();
});

describe("workspace lifecycle réel sur daemon dédié", { skip: !LIVE }, () => {
  it("exécute les assertions vertes, rouges puis corrigées sur leurs copies attestées", async (t) => {
    writeFileSync(join(fx.repo, "package.json"), JSON.stringify({ scripts: { test: "node check.cjs" } }) + "\n");
    mkdirSync(join(fx.repo, "node_modules"), { recursive: true });
    writeFileSync(join(fx.repo, "node_modules", "fixture.cjs"), "module.exports=42;\n");
    writeFileSync(join(fx.repo, "check.cjs"), 'const assert=require("node:assert/strict"); const fs=require("node:fs"); assert.equal(require("./node_modules/fixture.cjs"),42); assert.equal(fs.readFileSync("tracked.txt","utf8"),"avant\\n"); fs.writeFileSync("test-output.txt","sortie isolée\\n"); process.stdout.write("workspace-test-pass\\n");\n');
    for (const [content, success] of [["avant\n", true], ["rouge\n", false], ["avant\n", true]] as const) {
      writeFileSync(join(fx.repo, "tracked.txt"), content);
      const identity = verify.workspaceContentIdentity(fx.repo);
      const result = await verify.runWorkspaceVerify(fx.repo);
      verify.assertAuthenticVerifyResult(result);
      assert.equal(result.ran, true, result.summary);
      assert.equal(result.isolated, true);
      assert.equal(result.contentIdentity, identity);
      assert.equal(result.ok, success, result.stderr);
      assert.equal(result.exitCode === 0, success);
      assert.equal(result.timedOut, false);
      assert.match(result.stdout + result.stderr, success ? /workspace-test-pass/ : /AssertionError/);
      assert.equal(existsSync(join(fx.repo, "test-output.txt")), false);
      assert.equal(verify.workspaceContentIdentity(fx.repo), identity);
      cleanRuntime();
      t.diagnostic(JSON.stringify({ contentIdentity: result.contentIdentity, exitCode: result.exitCode,
        ran: result.ran, isolated: result.isolated, sourceUnchanged: true, cleanupProven: true }));
    }
  });

  it("collecte le diff exact puis applique le patch dans la cage sous le même lifecycle", async () => {
    writeFileSync(join(fx.repo, "tracked.txt"), "apres\n");
    const diff = await workspace.collectWorkspaceDiffInSandbox(fx.repo);
    assert.match(diff, /-avant\n\+apres/);
    cleanRuntime();
    commitAll(fx.repo, "base de la fixture application");
    const patchText = "diff --git a/tracked.txt b/tracked.txt\n--- a/tracked.txt\n+++ b/tracked.txt\n@@ -1 +1 @@\n-apres\n+final\n";
    const result = await workspace.applyPatchInSandbox({
      repoPathCanonical: fx.repo, patchText, author: "Fixture <fixture@invalid>", message: "fixture application",
    });
    assert.equal(result.ok, true, JSON.stringify(result.steps));
    assert.match(result.commitSha ?? "", /^[a-f0-9]{40}$/);
    assert.equal(result.rollbackAttempted, false);
    assert.equal(readFileSync(join(fx.repo, "tracked.txt"), "utf8"), "final\n");
    cleanRuntime();
    const rejected = await workspace.applyPatchInSandbox({
      repoPathCanonical: fx.repo, patchText, author: "Fixture <fixture@invalid>", message: "fixture rejected",
    });
    assert.equal(rejected.ok, false);
    assert.equal(rejected.rollbackAttempted, false);
    assert.equal(rejected.steps.at(-1)?.name, "git.apply.check");
    assert.equal(readFileSync(join(fx.repo, "tracked.txt"), "utf8"), "final\n");
    cleanRuntime();
  });

  it("arrête une commande trop longue sans abandonner sa cage ni son bail", async () => {
    writeFileSync(join(fx.repo, "check.cjs"), "setTimeout(() => {}, 30000);\n");
    const result = await workspace.runWorkspaceCommandInSandbox({
      repoPathCanonical: fx.repo, commandKey: "npm.test", timeoutMs: 1_000, verificationInput: true,
    });
    assert.equal(result.ok, false);
    assert.equal(result.timedOut, true);
    assert.equal(result.exitCode, 1);
    assert.equal(getSandboxLifecycleActiveCount(), 0);
    cleanRuntime();
  });

  it("construit un site, conserve ses octets après extinction et préserve la source", async (t) => {
    writeFileSync(join(fx.repo, "package.json"), JSON.stringify({ scripts: { build: "node build.cjs" } }));
    writeFileSync(join(fx.repo, "build.cjs"), 'const fs=require("node:fs"); fs.mkdirSync("dist",{recursive:true}); fs.writeFileSync("dist/index.html","<h1>Docker réel</h1>"); process.stdout.write("BUILD_READY\\n");');
    const identity = verify.workspaceContentIdentity(fx.repo);
    const chunks: string[] = [];
    const result = await workspace.runWorkspaceCommandInSandbox({ repoPathCanonical: fx.repo,
      commandKey: "npm.build", verificationInput: true, staticArtifact: true, onStdout: (chunk) => chunks.push(chunk) });
    assert.equal(result.ok, true, result.stderr); assert.equal(result.cancelled, false);
    assert.equal(result.staticArtifact?.files.find((file) => file.path === "index.html")?.content.toString(), "<h1>Docker réel</h1>");
    assert.equal(result.contentIdentity, identity); assert.equal(verify.workspaceContentIdentity(fx.repo), identity);
    assert.equal(existsSync(join(fx.repo, "dist")), false); assert.match(chunks.join(""), /BUILD_READY/);
    cleanRuntime();
    t.diagnostic(JSON.stringify({ kind: "static-build", sourceIdentity: identity, artifact: result.staticArtifact?.manifestSha256,
      exitCode: result.exitCode, sourceUnchanged: true, cleanupProven: true }));
  });

  it("annule réellement un build pendant son journal sans publier de sortie", async (t) => {
    writeFileSync(join(fx.repo, "build.cjs"), 'process.on("SIGTERM",()=>process.exit(0)); process.stdout.write("BUILD_WAITING\\n"); setTimeout(()=>{},30000);');
    const controller = new AbortController(); let observed = false;
    const identity = verify.workspaceContentIdentity(fx.repo);
    const result = await workspace.runWorkspaceCommandInSandbox({ repoPathCanonical: fx.repo,
      commandKey: "npm.build", verificationInput: true, staticArtifact: true, signal: controller.signal,
      onStdout: (chunk) => { if (chunk.includes("BUILD_WAITING")) { observed = true; controller.abort(); } } });
    assert.equal(observed, true, result.stderr); assert.equal(result.cancelled, true); assert.equal(result.ok, false);
    assert.equal(result.staticArtifact, undefined); assert.equal(verify.workspaceContentIdentity(fx.repo), identity);
    cleanRuntime();
    t.diagnostic(JSON.stringify({ kind: "static-build-cancel", exitCode: result.exitCode, signal: result.signal,
      cancelled: result.cancelled, artifactPublished: false, sourceUnchanged: true, cleanupProven: true }));
  });

});
