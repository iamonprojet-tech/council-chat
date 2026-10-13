import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import {
  acquireSandboxLifecycleLease, beginSandboxLifecycleDrain, degradeSandboxLifecycle,
  initializeSandboxLifecycleRuntime, isSandboxLifecycleReady,
  releaseSandboxLifecycleRuntimeLock, resetSandboxLifecycleForTests,
} from "./sandbox_lifecycle.ts";
import { linuxOnly } from "../test_helpers/linux_only.ts";
const LINUX_FLOCK = linuxOnly("flock(1) util-linux — verrou runtime du lifecycle sandbox");

const originalHost = process.env.DOCKER_HOST;
let root: string | undefined;
afterEach(async () => {
  await releaseSandboxLifecycleRuntimeLock();
  resetSandboxLifecycleForTests();
  if (originalHost === undefined) delete process.env.DOCKER_HOST;
  else process.env.DOCKER_HOST = originalHost;
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

async function readyRuntime() {
  root = mkdtempSync(join(tmpdir(), "boby-readiness-"));
  process.env.DOCKER_HOST = `unix://${root}/boby-docker/docker.sock`;
  const epoch = {
    version: 1 as const, invocation_id: "a".repeat(32), engine_id: "fixture-daemon",
    docker_root_dir: join(root, "docker-data"),
    endpoint_sha256: createHash("sha256").update(process.env.DOCKER_HOST).digest("hex"),
  };
  let unreadable = false;
  const boot = await initializeSandboxLifecycleRuntime({
    journalRoot: join(root, "sandbox-runtime"), keyRoot: join(root, "sandbox-gw-tmp"),
    resultRoot: join(root, "sandbox-results"),
    daemon: { endpointSha256: epoch.endpoint_sha256, readEpoch: () => {
      if (unreadable) throw new Error("epoch absent");
      return { ...epoch };
    } },
    run: (args) => ({ status: 0, stdout: args[0] === "info" ? JSON.stringify(epoch.engine_id) : "", stderr: "" }),
    sleep: () => {},
  });
  assert.equal(boot.clean, true, boot.reason);
  assert.equal(isSandboxLifecycleReady(), true);
  return { epoch, unreadable: () => { unreadable = true; } };
}

test("refuse avant initialisation malgré l'état ready par défaut", () => {
  assert.equal(isSandboxLifecycleReady(), false);
});
test("admet le runtime initialisé puis refuse après libération du verrou", LINUX_FLOCK, async () => {
  await readyRuntime();
  await releaseSandboxLifecycleRuntimeLock();
  assert.equal(isSandboxLifecycleReady(), false);
});
test("refuse un endpoint différent de celui lié au boot", LINUX_FLOCK, async () => {
  await readyRuntime();
  process.env.DOCKER_HOST += ".other";
  assert.equal(isSandboxLifecycleReady(), false);
});
test("refuse un epoch différent de celui lié au boot", LINUX_FLOCK, async () => {
  const { epoch } = await readyRuntime();
  epoch.invocation_id = "b".repeat(32);
  assert.equal(isSandboxLifecycleReady(), false);
});
test("refuse un epoch devenu illisible", LINUX_FLOCK, async () => {
  const fixture = await readyRuntime();
  fixture.unreadable();
  assert.equal(isSandboxLifecycleReady(), false);
});
test("refuse pendant le drain", LINUX_FLOCK, async () => {
  await readyRuntime();
  beginSandboxLifecycleDrain();
  assert.equal(isSandboxLifecycleReady(), false);
});
test("refuse après dégradation", LINUX_FLOCK, async () => {
  await readyRuntime();
  degradeSandboxLifecycle();
  assert.equal(isSandboxLifecycleReady(), false);
});
test("refuse après taint même si l'epoch reste lisible", LINUX_FLOCK, async () => {
  await readyRuntime();
  const lease = acquireSandboxLifecycleLease();
  lease.taint({ kind: "docker-command-unknown", status: null, signal: null, error: "fixture" });
  assert.equal(isSandboxLifecycleReady(), false);
  lease.release();
});
