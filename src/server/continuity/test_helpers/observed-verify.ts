import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertAuthenticVerifyResult, runWorkspaceVerify } from "../../engine/verify_step.ts";
import {
  getSandboxLifecycleActiveCount, initializeSandboxLifecycleRuntime,
  probeSandboxLifecycleResidues, releaseSandboxLifecycleRuntimeLock,
} from "../../jobs/sandbox_lifecycle.ts";

/** Même VERIFY observé que la production, avec un lifecycle privé propre à la fixture. */
export async function runObservedVerify(workspaceRoot: string) {
  assert.equal(process.env.NODE_ENV, "test");
  assert.match(process.env.DOCKER_HOST ?? "",
    /^unix:\/\/\/run\/user\/\d+\/boby-build-test\/[A-Za-z0-9][A-Za-z0-9._-]*\/boby-docker\/docker\.sock$/);
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "boby-continuity-verify-")));
  const roots = {
    journalRoot: join(root, "sandbox-runtime"), keyRoot: join(root, "sandbox-gw-tmp"),
    resultRoot: join(root, "sandbox-results"),
  };
  const variables = {
    BOBY_SANDBOX_RUNTIME_DIR: roots.journalRoot,
    BOBY_SANDBOX_GATEWAY_KEY_DIR: roots.keyRoot,
    BOBY_SANDBOX_RESULT_DIR: roots.resultRoot,
  };
  const saved = Object.fromEntries(Object.keys(variables).map((key) => [key, process.env[key]]));
  for (const [key, path] of Object.entries(variables)) {
    mkdirSync(path, { mode: 0o700 });
    process.env[key] = path;
  }
  const options = { ...roots, dockerBin: process.env.BOBY_EXECUTOR_DOCKER_BIN?.trim() || "docker" };
  try {
    const boot = await initializeSandboxLifecycleRuntime(options);
    assert.equal(boot.clean, true, boot.reason);
    const result = await runWorkspaceVerify(workspaceRoot, undefined, {
      isolation: "sandbox", canonicalize: () => realpathSync.native(workspaceRoot),
    });
    assertAuthenticVerifyResult(result);
    if (result.ran) assert.match(result.contentIdentity ?? "", /^[a-f0-9]{64}$/);
    return result;
  } finally {
    const residues = probeSandboxLifecycleResidues(options);
    try {
      assert.equal(getSandboxLifecycleActiveCount(), 0);
      await releaseSandboxLifecycleRuntimeLock();
      assert.equal(residues.clean, true, residues.reason);
      rmSync(root, { recursive: true });
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    }
  }
}
