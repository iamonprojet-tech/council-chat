/**
 * Commandes Docker d'une lease : ce qui reste vrai quand le client rend une
 * observation muette (aucun statut, aucune sortie) ou quand le daemon change
 * d'epoch PENDANT la commande asynchrone.
 *
 * Frontière daemon injectée (`daemon` + `run`) : aucune socket Docker réelle
 * n'est ouverte, aucune ressource n'est mutée.
 */
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import {
  acquireSandboxLifecycleLease,
  getSandboxLifecycleState,
  initializeSandboxLifecycleRuntime,
  releaseSandboxLifecycleRuntimeLock,
  resetSandboxLifecycleForTests,
  type SandboxDockerDaemonEpoch,
} from "./sandbox_lifecycle.ts";
import { linuxOnly } from "../test_helpers/linux_only.ts";
const LINUX_FLOCK = linuxOnly("flock(1) util-linux — verrou runtime du lifecycle sandbox");

const ENGINE_ID = "boby-lease-frontier-engine";
const INVOCATION = "5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e";
const RESTARTED = "6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f6f";

afterEach(async () => {
  try {
    await releaseSandboxLifecycleRuntimeLock();
  } catch {
    /* le reset ci-dessous ferme quoi qu'il arrive */
  }
  resetSandboxLifecycleForTests();
});

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "boby-lease-frontier-")));
  const dataRoot = join(root, "data");
  const worktreePath = join(root, "worktree");
  const journalRoot = join(root, "sandbox-runtime");
  const keyRoot = join(root, "sandbox-gw-tmp");
  const resultRoot = join(root, "sandbox-results");
  for (const dir of [dataRoot, worktreePath, journalRoot, keyRoot, resultRoot]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const socket = join(root, "boby-docker", "docker.sock");
  const endpointSha256 = createHash("sha256").update(`unix://${socket}`).digest("hex");
  let invocation = INVOCATION;
  return {
    root,
    journalRoot,
    keyRoot,
    resultRoot,
    worktreePath,
    restartDaemon: () => { invocation = RESTARTED; },
    boundary: {
      endpointSha256,
      readEpoch: (): SandboxDockerDaemonEpoch => ({
        version: 1,
        invocation_id: invocation,
        engine_id: ENGINE_ID,
        docker_root_dir: dataRoot,
        endpoint_sha256: endpointSha256,
      }),
    },
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

type Fixture = ReturnType<typeof fixture>;

function okRunner(args: string[]): { status: number; stdout: string; stderr: string } {
  return args[0] === "info"
    ? { status: 0, stdout: `"${ENGINE_ID}"\n`, stderr: "" }
    : { status: 0, stdout: "", stderr: "" };
}

async function bootedLease(fx: Fixture) {
  const boot = await initializeSandboxLifecycleRuntime({
    daemon: fx.boundary,
    run: okRunner,
    journalRoot: fx.journalRoot,
    keyRoot: fx.keyRoot,
    resultRoot: fx.resultRoot,
    sleep: () => {},
  });
  assert.equal(boot.clean, true, boot.reason);
  const lease = acquireSandboxLifecycleLease(undefined, {
    journalRoot: fx.journalRoot,
    keyRoot: fx.keyRoot,
    resultRoot: fx.resultRoot,
    worktreePath: fx.worktreePath,
  });
  lease.bindDaemon(okRunner);
  return lease;
}

test("une commande Docker sans statut ni sortie taint la lease sans cause inventée", LINUX_FLOCK, async () => {
  const fx = fixture();
  try {
    const lease = await bootedLease(fx);
    const result = lease.runDockerCommand(
      ["ps", "-aq", "--filter", `label=${lease.runLabel}`],
      () => ({ status: null, stdout: "", stderr: "" }),
    );
    assert.equal(result.transportUnknown, true);
    assert.equal(result.transportUnknownKind, "docker-command-unknown");
    // Aucune sortie n'est disponible : la cause reste explicitement nulle.
    assert.equal(result.stderr, "");
    assert.equal(result.error, null);
    assert.equal(getSandboxLifecycleState(), "tainted");
    assert.equal(lease.signal.aborted, true);
    assert.throws(() => lease.markClean(), /docker-command-unknown/);
    lease.release();
  } finally {
    fx.cleanup();
  }
});

test("un client Docker qui jette taint la lease en conservant sa cause", LINUX_FLOCK, async () => {
  const fx = fixture();
  try {
    const lease = await bootedLease(fx);
    const sync = lease.runDockerCommand(["ps", "-aq"], () => {
      throw new Error("client docker introuvable");
    });
    assert.equal(sync.transportUnknown, true);
    assert.equal(sync.transportUnknownKind, "docker-client-spawn-error");
    assert.equal(sync.error?.message, "client docker introuvable");
    assert.equal(getSandboxLifecycleState(), "tainted");
    lease.release();
  } finally {
    fx.cleanup();
  }
});

test("un client Docker asynchrone qui rejette taint la lease en conservant sa cause", LINUX_FLOCK, async () => {
  const fx = fixture();
  try {
    const lease = await bootedLease(fx);
    const result = await lease.runDockerCommandAsync(["network", "ls", "-q"], async () => {
      throw new Error("socket fermée en vol");
    });
    assert.equal(result.transportUnknown, true);
    assert.equal(result.transportUnknownKind, "docker-client-spawn-error");
    assert.equal(result.error?.message, "socket fermée en vol");
    assert.equal(getSandboxLifecycleState(), "tainted");
    lease.release();
  } finally {
    fx.cleanup();
  }
});

test("une commande Docker asynchrone muette taint la lease sans cause inventée", LINUX_FLOCK, async () => {
  const fx = fixture();
  try {
    const lease = await bootedLease(fx);
    const result = await lease.runDockerCommandAsync(
      ["network", "ls", "-q", "--filter", `label=${lease.runLabel}`],
      async () => ({ status: null, stdout: "", stderr: "" }),
    );
    assert.equal(result.transportUnknown, true);
    assert.equal(result.transportUnknownKind, "docker-command-unknown");
    assert.equal(result.stderr, "");
    assert.equal(result.error, null);
    assert.equal(getSandboxLifecycleState(), "tainted");
    assert.equal(lease.signal.aborted, true);
    lease.release();
  } finally {
    fx.cleanup();
  }
});

test("un daemon redémarré PENDANT une commande asynchrone rend son statut 0 sans valeur", LINUX_FLOCK, async () => {
  const fx = fixture();
  try {
    const lease = await bootedLease(fx);
    const result = await lease.runDockerCommandAsync(["rm", "-f", "boby-sbox-x"], async () => {
      // Le daemon dédié est relancé alors que la commande est en vol : le
      // status 0 rendu ensuite ne prouve plus rien sur l'état observé.
      fx.restartDaemon();
      return { status: 0, stdout: "boby-sbox-x\n", stderr: "" };
    });
    assert.equal(result.transportUnknown, true);
    assert.equal(result.transportUnknownKind, "docker-daemon-epoch-changed");
    assert.equal(result.status, null, "le statut observé est abandonné, pas recyclé");
    assert.equal(getSandboxLifecycleState(), "tainted");
    assert.equal(lease.signal.aborted, true);
    lease.release();
  } finally {
    fx.cleanup();
  }
});
