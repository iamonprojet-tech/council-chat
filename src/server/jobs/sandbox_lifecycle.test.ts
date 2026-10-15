import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import {
  acquireSandboxLifecycleLease,
  awaitSandboxLifecycleDrain,
  beginSandboxLifecycleDrain,
  degradeSandboxLifecycle,
  getSandboxLifecycleActiveCount,
  getSandboxLifecycleState,
  initializeSandboxLifecycleRuntime,
  probeSandboxLifecycleResidues,
  releaseSandboxLifecycleRuntimeLock,
  resetSandboxLifecycleForTests,
  strictCleanupSandboxRun,
} from "./sandbox_lifecycle.ts";
// Verrou runtime : flock(1) sous Linux, perl du système sous macOS (runtimeLockCommand).
const LINUX_FLOCK = { skip: process.platform === "linux" || process.platform === "darwin" ? false : "flock(2) : Linux ou macOS requis" };

afterEach(async () => {
  await releaseSandboxLifecycleRuntimeLock();
  resetSandboxLifecycleForTests();
});

function lifecycleFixture() {
  const root = mkdtempSync(join(tmpdir(), "boby-lifecycle-"));
  const worktree = join(root, "worktree");
  const journalRoot = join(root, "sandbox-runtime");
  const keyRoot = join(root, "sandbox-gw-tmp");
  const resultRoot = join(root, "sandbox-results");
  mkdirSync(worktree);
  return { root, worktree, journalRoot, keyRoot, resultRoot };
}

function cleanDockerRun(args: string[]) {
  if (args[0] === "info") return { status: 0, stdout: '"daemon-test-1234"\n', stderr: "" };
  return { status: 0, stdout: "", stderr: "" };
}

const TEST_ENDPOINT_SHA256 = "e".repeat(64);
const TEST_EPOCH_A = "a".repeat(32);
const TEST_EPOCH_B = "b".repeat(32);

function lifecycleDaemon(invocationId = TEST_EPOCH_A) {
  return {
    endpointSha256: TEST_ENDPOINT_SHA256,
    readEpoch: () => ({
      version: 1 as const,
      invocation_id: invocationId,
      engine_id: "daemon-test-1234",
      docker_root_dir: "/tmp/boby-docker/data",
      endpoint_sha256: TEST_ENDPOINT_SHA256,
    }),
  };
}

test("le drain annule toutes les cages et attend leurs finally", async () => {
  const first = acquireSandboxLifecycleLease();
  const second = acquireSandboxLifecycleLease();
  assert.equal(getSandboxLifecycleActiveCount(), 2);

  beginSandboxLifecycleDrain();
  assert.equal(first.signal.aborted, true);
  assert.equal(second.signal.aborted, true);
  assert.equal(getSandboxLifecycleState(), "draining");
  assert.throws(() => acquireSandboxLifecycleLease(), /draining/);

  let drained = false;
  const waiting = awaitSandboxLifecycleDrain().then(() => { drained = true; });
  await Promise.resolve();
  assert.equal(drained, false);
  first.markClean();
  first.release();
  await Promise.resolve();
  assert.equal(drained, false);
  second.markClean();
  second.release();
  await waiting;
  assert.equal(drained, true);
  assert.equal(getSandboxLifecycleActiveCount(), 0);
});

test("une runtime dégradée refuse toute nouvelle cage", () => {
  degradeSandboxLifecycle();
  assert.equal(getSandboxLifecycleState(), "degraded");
  assert.throws(() => acquireSandboxLifecycleLease(), /degraded/);
});

test("un AbortSignal externe est relayé à la lease interne", () => {
  const controller = new AbortController();
  const lease = acquireSandboxLifecycleLease(controller.signal);
  controller.abort();
  assert.equal(lease.signal.aborted, true);
  lease.markClean();
  lease.release();
});

test("une lease sans preuve de nettoyage dégrade atomiquement le runtime", () => {
  const lease = acquireSandboxLifecycleLease();
  lease.release();
  assert.equal(getSandboxLifecycleState(), "degraded");
  assert.throws(() => acquireSandboxLifecycleLease(), /degraded/);
});

test("le probe boot est read-only et ferme le runtime au moindre résidu", () => {
  const calls: string[][] = [];
  const result = probeSandboxLifecycleResidues({
    daemon: lifecycleDaemon(),
    keyRoot: "/nonexistent/boby/sandbox-gw-tmp",
    resultRoot: "/nonexistent/boby/sandbox-results",
    run: (args) => {
      calls.push(args);
      if (args[0] === "info") return cleanDockerRun(args);
      return args[0] === "ps"
        ? { status: 0, stdout: "deadbeefcafe\n", stderr: "" }
        : { status: 0, stdout: "", stderr: "" };
    },
  });
  assert.equal(result.clean, false);
  assert.match(result.reason ?? "", /résiduelle/);
  assert.equal(getSandboxLifecycleState(), "degraded");
  assert.throws(() => acquireSandboxLifecycleLease(), /degraded/);
  assert.ok(calls.length >= 1);
});

test("le journal est fsync avant le run puis supprimé seulement après preuve locale", LINUX_FLOCK, async () => {
  const fx = lifecycleFixture();
  try {
    const boot = await initializeSandboxLifecycleRuntime({
      daemon: lifecycleDaemon(),
      run: cleanDockerRun,
      journalRoot: fx.journalRoot,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
      sleep: () => {},
    });
    assert.equal(boot.clean, true);
    const lease = acquireSandboxLifecycleLease(undefined, {
      journalRoot: fx.journalRoot,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
      worktreePath: fx.worktree,
    });
    const journal = join(fx.journalRoot, `${lease.runId}.json`);
    assert.equal(existsSync(journal), true);
    lease.bindDaemon(cleanDockerRun);
    assert.match(readFileSync(journal, "utf8"), /daemon-test-1234/);
    lease.markClean();
    lease.release();
    assert.equal(existsSync(journal), false);
    assert.equal(getSandboxLifecycleState(), "ready");
  } finally {
    await releaseSandboxLifecycleRuntimeLock();
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("un délai applicatif avec status Docker connu ne taint pas le runtime", LINUX_FLOCK, async () => {
  const fx = lifecycleFixture();
  try {
    const boot = await initializeSandboxLifecycleRuntime({
      daemon: lifecycleDaemon(),
      run: cleanDockerRun,
      journalRoot: fx.journalRoot,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
      sleep: () => {},
    });
    assert.equal(boot.clean, true);
    const lease = acquireSandboxLifecycleLease(undefined, {
      journalRoot: fx.journalRoot,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
      worktreePath: fx.worktree,
    });
    lease.bindDaemon(cleanDockerRun);

    const result = await lease.runDockerCommandAsync(["run", "--rm", "fixture"], async () => ({
      status: 1,
      signal: null,
      error: null,
      timedOut: true,
      stdout: "",
      stderr: "test timeout",
    }));

    assert.equal(result.timedOut, true);
    assert.equal(result.transportUnknown, false);
    assert.equal(result.transportUnknownKind, null);
    assert.equal(lease.signal.aborted, false);
    assert.equal(getSandboxLifecycleState(), "ready");
    lease.markClean();
    lease.release();
    assert.equal(getSandboxLifecycleState(), "ready");
  } finally {
    await releaseSandboxLifecycleRuntimeLock();
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("une taint Docker conserve le journal lié et interdit toute preuve clean", LINUX_FLOCK, async () => {
  const fx = lifecycleFixture();
  try {
    const boot = await initializeSandboxLifecycleRuntime({
      daemon: lifecycleDaemon(),
      run: cleanDockerRun,
      journalRoot: fx.journalRoot,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
      sleep: () => {},
    });
    assert.equal(boot.clean, true);
    const lease = acquireSandboxLifecycleLease(undefined, {
      journalRoot: fx.journalRoot,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
      worktreePath: fx.worktree,
    });
    lease.bindDaemon(cleanDockerRun);
    const journal = join(fx.journalRoot, `${lease.runId}.json`);
    lease.taint({
      kind: "docker-client-timeout",
      status: null,
      signal: null,
      error: null,
    });
    assert.equal(lease.signal.aborted, true);
    assert.throws(() => lease.markClean(), /transport Docker inconnu/);
    lease.release();
    assert.equal(existsSync(journal), true);
    const probe = probeSandboxLifecycleResidues({
      run: () => { throw new Error("probe Docker interdit après taint"); },
      journalRoot: fx.journalRoot,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
    });
    assert.equal(probe.clean, false);
    assert.match(probe.reason ?? "", /runtime tainted/);
  } finally {
    await releaseSandboxLifecycleRuntimeLock();
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("une taint Docker conserve seulement son journal et laisse une lease saine nettoyer le sien", LINUX_FLOCK, async () => {
  const fx = lifecycleFixture();
  let tainted: ReturnType<typeof acquireSandboxLifecycleLease> | null = null;
  let healthy: ReturnType<typeof acquireSandboxLifecycleLease> | null = null;
  try {
    const boot = await initializeSandboxLifecycleRuntime({
      daemon: lifecycleDaemon(),
      run: cleanDockerRun,
      journalRoot: fx.journalRoot,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
      sleep: () => {},
    });
    assert.equal(boot.clean, true);
    tainted = acquireSandboxLifecycleLease(undefined, {
      journalRoot: fx.journalRoot,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
      worktreePath: fx.worktree,
    });
    healthy = acquireSandboxLifecycleLease(undefined, {
      journalRoot: fx.journalRoot,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
      worktreePath: fx.worktree,
    });
    tainted.bindDaemon(cleanDockerRun);
    healthy.bindDaemon(cleanDockerRun);
    const taintedJournal = join(fx.journalRoot, `${tainted.runId}.json`);
    const healthyJournal = join(fx.journalRoot, `${healthy.runId}.json`);

    tainted.taint({
      kind: "docker-client-signal",
      status: null,
      signal: "SIGKILL",
      error: null,
    });

    assert.equal(tainted.signal.aborted, true);
    assert.equal(healthy.signal.aborted, false);
    assert.throws(() => tainted!.markClean(), /transport Docker inconnu/);
    healthy.markClean();
    healthy.release();
    tainted.release();

    assert.equal(existsSync(taintedJournal), true);
    assert.equal(existsSync(healthyJournal), false);
    assert.equal(getSandboxLifecycleState(), "tainted");
  } finally {
    healthy?.release();
    tainted?.release();
    await releaseSandboxLifecycleRuntimeLock();
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("un status 1 de create ferme la lease et interdit toute commande Docker suivante", LINUX_FLOCK, async () => {
  const fx = lifecycleFixture();
  try {
    const boot = await initializeSandboxLifecycleRuntime({
      daemon: lifecycleDaemon(),
      run: cleanDockerRun,
      journalRoot: fx.journalRoot,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
      sleep: () => {},
    });
    assert.equal(boot.clean, true);
    const lease = acquireSandboxLifecycleLease(undefined, {
      journalRoot: fx.journalRoot,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
      worktreePath: fx.worktree,
    });
    lease.bindDaemon(cleanDockerRun);
    let calls = 0;
    const failed = lease.runDockerCommand(["create", "alpine"], () => {
      calls += 1;
      return { status: 1, stdout: "", stderr: "daemon disconnected" };
    });
    assert.equal(failed.transportUnknownKind, "docker-mutation-failed");
    assert.equal(getSandboxLifecycleState(), "tainted");
    const blocked = lease.runDockerCommand(["rm", "-f", "deadbeef"], () => {
      calls += 1;
      return { status: 0, stdout: "", stderr: "" };
    });
    assert.equal(blocked.transportUnknown, true);
    assert.equal(calls, 1);
    assert.throws(() => lease.markClean(), /transport Docker inconnu/);
    lease.release();
  } finally {
    await releaseSandboxLifecycleRuntimeLock();
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("un changement d'epoch entre requête et réponse est inconnu et conserve le journal", LINUX_FLOCK, async () => {
  const fx = lifecycleFixture();
  let invocationId = TEST_EPOCH_A;
  const daemon = {
    ...lifecycleDaemon(),
    readEpoch: () => lifecycleDaemon(invocationId).readEpoch(),
  };
  try {
    const boot = await initializeSandboxLifecycleRuntime({
      daemon,
      run: cleanDockerRun,
      journalRoot: fx.journalRoot,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
      sleep: () => {},
    });
    assert.equal(boot.clean, true);
    const lease = acquireSandboxLifecycleLease(undefined, {
      journalRoot: fx.journalRoot,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
      worktreePath: fx.worktree,
    });
    lease.bindDaemon(cleanDockerRun);
    const journal = join(fx.journalRoot, `${lease.runId}.json`);
    assert.match(readFileSync(journal, "utf8"), new RegExp(`"daemon_epoch":"${TEST_EPOCH_A}"`));
    const result = lease.runDockerCommand(["network", "create", "late"], () => {
      invocationId = TEST_EPOCH_B;
      return { status: 0, stdout: "late\n", stderr: "" };
    });
    assert.equal(result.transportUnknownKind, "docker-daemon-epoch-changed");
    assert.equal(getSandboxLifecycleState(), "tainted");
    assert.throws(() => lease.markClean(), /transport Docker inconnu/);
    lease.release();
    assert.equal(existsSync(journal), true);
  } finally {
    await releaseSandboxLifecycleRuntimeLock();
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("le cleanup refuse un nom ou owner Docker non prouvé", () => {
  const runId = "a".repeat(32);
  const ownerId = "b".repeat(32);
  const id = "c".repeat(12);
  const calls: string[][] = [];
  assert.throws(() => strictCleanupSandboxRun(runId, ownerId, (args) => {
    calls.push(args);
    if (args[0] === "ps") return { status: 0, stdout: `${id}\n`, stderr: "" };
    if (args[0] === "network") return { status: 0, stdout: "", stderr: "" };
    if (args[0] === "inspect") {
      return {
        status: 0,
        stdout: JSON.stringify([{
          Name: `/boby-sbox-${runId}`,
          Config: { Labels: {
            "boby.sandbox.managed": "1",
            "boby.sandbox.run": runId,
            "boby.sandbox.owner": "d".repeat(32),
            "boby.sandbox.kind": "cage",
          } },
        }]),
        stderr: "",
      };
    }
    return { status: 0, stdout: "", stderr: "" };
  }, () => {}), /identité container non prouvée/);
  assert.equal(calls.some((args) => args[0] === "rm"), false);
});

test("un journal lié refuse le même epoch puis se réconcilie seulement après reset causal", LINUX_FLOCK, async () => {
  const fx = lifecycleFixture();
  try {
    const boot = await initializeSandboxLifecycleRuntime({
      daemon: lifecycleDaemon(),
      run: cleanDockerRun,
      journalRoot: fx.journalRoot,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
      sleep: () => {},
    });
    assert.equal(boot.clean, true);
    const lease = acquireSandboxLifecycleLease(undefined, {
      journalRoot: fx.journalRoot,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
      worktreePath: fx.worktree,
    });
    lease.bindDaemon(cleanDockerRun);
    const journal = join(fx.journalRoot, `${lease.runId}.json`);
    lease.release(); // simule une fin sans preuve / un prochain boot après crash
    assert.equal(existsSync(journal), true);

    await releaseSandboxLifecycleRuntimeLock();
    resetSandboxLifecycleForTests();
    const calls: string[][] = [];
    const replay = await initializeSandboxLifecycleRuntime({
      daemon: lifecycleDaemon(),
      run: (args) => {
        calls.push(args);
        return cleanDockerRun(args);
      },
      journalRoot: fx.journalRoot,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
      sleep: () => {},
    });
    assert.equal(replay.clean, false);
    assert.match(replay.reason ?? "", /epoch actif — reset requis/);
    assert.equal(existsSync(journal), true);
    assert.equal(calls.some((args) => args[0] === "rm" ||
      (args[0] === "network" && args[1] === "rm")), false);
    assert.throws(() => acquireSandboxLifecycleLease(), /degraded/);

    await releaseSandboxLifecycleRuntimeLock();
    resetSandboxLifecycleForTests();
    const recovered = await initializeSandboxLifecycleRuntime({
      daemon: lifecycleDaemon(TEST_EPOCH_B),
      run: cleanDockerRun,
      journalRoot: fx.journalRoot,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
      sleep: () => {},
    });
    assert.equal(recovered.clean, true);
    assert.equal(existsSync(journal), false);
    assert.equal(getSandboxLifecycleState(), "ready");
  } finally {
    await releaseSandboxLifecycleRuntimeLock();
    rmSync(fx.root, { recursive: true, force: true });
  }
});

test("le flock noyau interdit une seconde instance sur les mêmes racines", LINUX_FLOCK, async () => {
  const fx = lifecycleFixture();
  try {
    const boot = await initializeSandboxLifecycleRuntime({
      daemon: lifecycleDaemon(),
      run: cleanDockerRun,
      journalRoot: fx.journalRoot,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
      sleep: () => {},
    });
    assert.equal(boot.clean, true);
    const moduleUrl = new URL("./sandbox_lifecycle.ts", import.meta.url).href;
    const childSource = `
      const runtime = await import(process.env.BOBY_TEST_LIFECYCLE_MODULE);
      const run = (args) => args[0] === "info"
        ? { status: 0, stdout: '"daemon-test-1234"\\n', stderr: "" }
        : { status: 0, stdout: "", stderr: "" };
      const endpointSha256 = "e".repeat(64);
      const daemon = {
        endpointSha256,
        readEpoch: () => ({
          version: 1,
          invocation_id: "a".repeat(32),
          engine_id: "daemon-test-1234",
          docker_root_dir: "/tmp/boby-docker/data",
          endpoint_sha256: endpointSha256,
        }),
      };
      try {
        await runtime.initializeSandboxLifecycleRuntime({
          daemon,
          run,
          journalRoot: process.env.BOBY_TEST_JOURNAL,
          keyRoot: process.env.BOBY_TEST_KEY,
          resultRoot: process.env.BOBY_TEST_RESULT,
          sleep: () => {},
        });
        process.exit(2);
      } catch (error) {
        process.stderr.write(String(error));
        process.exit(/verrou déjà détenu/.test(String(error)) ? 0 : 3);
      }
    `;
    const child = spawnSync(process.execPath, ["--input-type=module", "--eval", childSource], {
      encoding: "utf8",
      timeout: 10_000,
      env: {
        ...process.env,
        BOBY_TEST_LIFECYCLE_MODULE: moduleUrl,
        BOBY_TEST_JOURNAL: fx.journalRoot,
        BOBY_TEST_KEY: fx.keyRoot,
        BOBY_TEST_RESULT: fx.resultRoot,
      },
    });
    assert.equal(child.status, 0, child.stderr);
    assert.match(child.stderr, /verrou déjà détenu/);
  } finally {
    await releaseSandboxLifecycleRuntimeLock();
    rmSync(fx.root, { recursive: true, force: true });
  }
});
