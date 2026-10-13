/**
 * Bail de cycle de vie sandbox — preuves d'epoch autour de CHAQUE commande.
 *
 * La frontière daemon n'entre que par le point d'injection produit existant
 * (`daemon`), jamais par `process.env` : `sandboxDockerDaemonBoundaryFromEnv`
 * reste inchangée et continue de refuser ces racines de test. Aucun daemon
 * Docker vivant n'est requis — le runner est injecté.
 */
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import {
  acquireSandboxLifecycleLease,
  getSandboxLifecycleActiveCount,
  getSandboxLifecycleState,
  initializeSandboxLifecycleRuntime,
  releaseSandboxLifecycleRuntimeLock,
  resetSandboxLifecycleForTests,
} from "./sandbox_lifecycle.ts";
import { linuxOnly } from "../test_helpers/linux_only.ts";
const LINUX_FLOCK = linuxOnly("flock(1) util-linux — verrou runtime du lifecycle sandbox");

const ENGINE_ID = "boby-lease-test-engine-01";
const INVOCATION = "0123456789abcdef0123456789abcdef";

afterEach(async () => {
  await releaseSandboxLifecycleRuntimeLock();
  resetSandboxLifecycleForTests();
});

interface Epoch {
  version: 1;
  invocation_id: string;
  engine_id: string;
  docker_root_dir: string;
  endpoint_sha256: string;
}

interface Fixture {
  root: string;
  journalRoot: string;
  keyRoot: string;
  resultRoot: string;
  worktreePath: string;
  epochFile: string;
  endpointSha256: string;
  epoch: Epoch;
  writeEpoch: (patch: Partial<Epoch>) => void;
  dropEpoch: () => void;
  boundary: { endpointSha256: string; readEpoch: () => Epoch };
  cleanup: () => void;
}

function fixture(): Fixture {
  const root = mkdtempSync(join(tmpdir(), "boby-lease-"));
  const dataRoot = join(root, "data");
  const worktreePath = join(root, "worktree");
  mkdirSync(dataRoot, { recursive: true, mode: 0o700 });
  mkdirSync(worktreePath, { recursive: true, mode: 0o700 });
  const socket = join(root, "boby-docker", "docker.sock");
  const endpointSha256 = createHash("sha256").update(`unix://${socket}`).digest("hex");
  const epochFile = join(root, "epoch.json");
  const epoch: Epoch = {
    version: 1,
    invocation_id: INVOCATION,
    engine_id: ENGINE_ID,
    docker_root_dir: dataRoot,
    endpoint_sha256: endpointSha256,
  };
  const writeEpoch = (patch: Partial<Epoch>): void => {
    writeFileSync(epochFile, `${JSON.stringify({ ...epoch, ...patch })}\n`, { mode: 0o600 });
  };
  writeEpoch({});
  return {
    root,
    journalRoot: join(root, "sandbox-runtime"),
    keyRoot: join(root, "sandbox-gw-tmp"),
    resultRoot: join(root, "sandbox-results"),
    worktreePath,
    epochFile,
    endpointSha256,
    epoch,
    writeEpoch,
    dropEpoch: () => rmSync(epochFile, { force: true }),
    boundary: {
      endpointSha256,
      readEpoch: () => JSON.parse(readFileSync(epochFile, "utf8")) as Epoch,
    },
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function okRunner(stdout = ""): (args: string[]) => { status: number; stdout: string; stderr: string } {
  return (args) => (args[0] === "info"
    ? { status: 0, stdout: `"${ENGINE_ID}"\n`, stderr: "" }
    : { status: 0, stdout, stderr: "" });
}

async function bootedLease(fx: Fixture, runner = okRunner()) {
  const boot = await initializeSandboxLifecycleRuntime({
    daemon: fx.boundary,
    run: runner,
    journalRoot: fx.journalRoot,
    keyRoot: fx.keyRoot,
    resultRoot: fx.resultRoot,
    sleep: () => {},
  });
  assert.equal(boot.clean, true, boot.reason);
  return acquireSandboxLifecycleLease(undefined, {
    journalRoot: fx.journalRoot,
    keyRoot: fx.keyRoot,
    resultRoot: fx.resultRoot,
    worktreePath: fx.worktreePath,
  });
}

test("un bail lié au daemon exécute des commandes Docker prouvées puis se libère proprement", LINUX_FLOCK, async () => {
  const fx = fixture();
  try {
    const lease = await bootedLease(fx);
    assert.match(lease.runId, /^[a-f0-9]{32}$/);
    assert.equal(lease.runLabel, `boby.sandbox.run=${lease.runId}`);
    assert.match(lease.ownerId, /^[a-f0-9]{32}$/);
    assert.equal(getSandboxLifecycleActiveCount(), 1);

    lease.bindDaemon(okRunner());
    const journal = JSON.parse(
      readFileSync(join(fx.journalRoot, `${lease.runId}.json`), "utf8"),
    ) as { daemon_id: string; daemon_epoch: string; daemon_endpoint_sha256: string };
    assert.equal(journal.daemon_id, ENGINE_ID);
    assert.equal(journal.daemon_epoch, INVOCATION);
    assert.equal(journal.daemon_endpoint_sha256, fx.endpointSha256);

    const result = lease.runDockerCommand(["ps", "-aq"], okRunner("id-sortie"));
    assert.equal(result.transportUnknown, false);
    assert.equal(result.status, 0);
    assert.equal(result.stdout.trim(), "id-sortie");

    const asyncResult = await lease.runDockerCommandAsync(
      ["network", "ls", "-q"],
      async () => ({ status: 0, stdout: "net", stderr: "" }),
    );
    assert.equal(asyncResult.transportUnknown, false);
    assert.equal(asyncResult.stdout.trim(), "net");

    lease.markClean();
    lease.release();
    assert.equal(getSandboxLifecycleActiveCount(), 0);
    assert.equal(getSandboxLifecycleState(), "ready");
    lease.release();
    assert.throws(() => lease.bindDaemon(okRunner()), /lease déjà libérée/);
    assert.throws(() => lease.runDockerCommand(["ps"], okRunner()), /lease déjà libérée/);
    assert.throws(() => lease.markClean(), /lease déjà libérée/);
    await assert.rejects(
      () => lease.runDockerCommandAsync(["ps"], async () => ({ status: 0, stdout: "", stderr: "" })),
      /lease déjà libérée/,
    );
  } finally {
    fx.cleanup();
  }
});

test("une liaison daemon sans epoch lisible taint le runtime et refuse le bail", LINUX_FLOCK, async () => {
  const fx = fixture();
  try {
    const lease = await bootedLease(fx);
    fx.dropEpoch();
    assert.throws(() => lease.bindDaemon(okRunner()), /liaison daemon sans epoch/);
    assert.equal(getSandboxLifecycleState(), "tainted");
    lease.release();
  } finally {
    fx.cleanup();
  }
});

test("un epoch modifié avant la liaison ferme le runtime", LINUX_FLOCK, async () => {
  const fx = fixture();
  try {
    const lease = await bootedLease(fx);
    fx.writeEpoch({ invocation_id: "f".repeat(32) });
    assert.throws(() => lease.bindDaemon(okRunner()), /daemon changé avant liaison/);
    assert.equal(getSandboxLifecycleState(), "tainted");
    lease.release();
  } finally {
    fx.cleanup();
  }
});

test("un epoch qui disparaît pendant la liaison refuse la preuve finale", LINUX_FLOCK, async () => {
  const fx = fixture();
  try {
    const lease = await bootedLease(fx);
    assert.throws(
      () => lease.bindDaemon((args) => {
        const answer = okRunner()(args);
        fx.dropEpoch();
        return answer;
      }),
      /liaison daemon sans preuve finale/,
    );
    assert.equal(getSandboxLifecycleState(), "tainted");
    lease.release();
  } finally {
    fx.cleanup();
  }
});

test("un epoch qui change pendant la liaison refuse la liaison", LINUX_FLOCK, async () => {
  const fx = fixture();
  try {
    const lease = await bootedLease(fx);
    assert.throws(
      () => lease.bindDaemon((args) => {
        const answer = okRunner()(args);
        fx.writeEpoch({ invocation_id: "a".repeat(32) });
        return answer;
      }),
      /daemon changé pendant la liaison/,
    );
    assert.equal(getSandboxLifecycleState(), "tainted");
    lease.release();
  } finally {
    fx.cleanup();
  }
});

test("aucune commande Docker n'est admise avant la liaison du daemon", LINUX_FLOCK, async () => {
  const fx = fixture();
  try {
    const lease = await bootedLease(fx);
    assert.throws(
      () => lease.runDockerCommand(["ps"], okRunner()),
      /commande Docker avant liaison daemon/,
    );
    await assert.rejects(
      () => lease.runDockerCommandAsync(["ps"], async () => ({ status: 0, stdout: "", stderr: "" })),
      /commande Docker avant liaison daemon/,
    );
    lease.release();
    assert.equal(getSandboxLifecycleState(), "degraded");
  } finally {
    fx.cleanup();
  }
});

test("un epoch illisible ou changé avant une commande rend le transport inconnu", LINUX_FLOCK, async () => {
  for (const mutate of ["drop", "rotate"] as const) {
    const fx = fixture();
    try {
      const lease = await bootedLease(fx);
      lease.bindDaemon(okRunner());
      if (mutate === "drop") fx.dropEpoch();
      else fx.writeEpoch({ invocation_id: "b".repeat(32) });
      const result = lease.runDockerCommand(["ps"], okRunner());
      assert.equal(result.transportUnknown, true);
      assert.equal(result.transportUnknownKind, "docker-daemon-epoch-changed");
      assert.equal(getSandboxLifecycleState(), "tainted");
      // Une lease déjà tainted ne relance plus aucune commande.
      let called = false;
      const again = lease.runDockerCommand(["ps"], () => {
        called = true;
        return { status: 0, stdout: "", stderr: "" };
      });
      assert.equal(called, false);
      assert.equal(again.transportUnknown, true);
      assert.match(again.stderr, /lease déjà tainted/);
      lease.release();
    } finally {
      fx.cleanup();
      await releaseSandboxLifecycleRuntimeLock();
      resetSandboxLifecycleForTests();
    }
  }
});

test("un epoch illisible ou changé avant une commande async rend le transport inconnu", LINUX_FLOCK, async () => {
  for (const mutate of ["drop", "rotate"] as const) {
    const fx = fixture();
    try {
      const lease = await bootedLease(fx);
      lease.bindDaemon(okRunner());
      if (mutate === "drop") fx.dropEpoch();
      else fx.writeEpoch({ invocation_id: "c".repeat(32) });
      const result = await lease.runDockerCommandAsync(
        ["ps"],
        async () => ({ status: 0, stdout: "", stderr: "" }),
      );
      assert.equal(result.transportUnknown, true);
      assert.equal(getSandboxLifecycleState(), "tainted");
      const again = await lease.runDockerCommandAsync(
        ["ps"],
        async () => ({ status: 0, stdout: "", stderr: "" }),
      );
      assert.match(again.stderr, /lease déjà tainted/);
      lease.release();
    } finally {
      fx.cleanup();
      await releaseSandboxLifecycleRuntimeLock();
      resetSandboxLifecycleForTests();
    }
  }
});

test("une commande Docker qui lève est normalisée en transport inconnu et taint la lease", LINUX_FLOCK, async () => {
  const fx = fixture();
  try {
    const lease = await bootedLease(fx);
    lease.bindDaemon(okRunner());
    const result = lease.runDockerCommand(["ps"], () => {
      throw new Error("client Docker absent");
    });
    assert.equal(result.transportUnknown, true);
    assert.equal(getSandboxLifecycleState(), "tainted");
    assert.throws(() => lease.markClean(), /transport Docker inconnu/);
    lease.release();
  } finally {
    fx.cleanup();
  }
});

test("une commande Docker async qui rejette est normalisée en transport inconnu", LINUX_FLOCK, async () => {
  const fx = fixture();
  try {
    const lease = await bootedLease(fx);
    lease.bindDaemon(okRunner());
    const result = await lease.runDockerCommandAsync(["ps"], async () => {
      throw new Error("socket fermé");
    });
    assert.equal(result.transportUnknown, true);
    assert.equal(getSandboxLifecycleState(), "tainted");
    lease.release();
  } finally {
    fx.cleanup();
  }
});

test("un epoch perdu APRÈS la commande invalide quand même le résultat", LINUX_FLOCK, async () => {
  const fx = fixture();
  try {
    const lease = await bootedLease(fx);
    lease.bindDaemon(okRunner());
    const result = lease.runDockerCommand(["ps"], () => {
      fx.dropEpoch();
      return { status: 0, stdout: "trop-tard", stderr: "" };
    });
    assert.equal(result.transportUnknown, true);
    assert.equal(result.stdout, "");
    assert.equal(getSandboxLifecycleState(), "tainted");
    lease.release();
  } finally {
    fx.cleanup();
  }
});

test("le bail refuse une persistance qui ne correspond pas au runtime initialisé", LINUX_FLOCK, async () => {
  const fx = fixture();
  const other = fixture();
  try {
    await initializeSandboxLifecycleRuntime({
      daemon: fx.boundary,
      run: okRunner(),
      journalRoot: fx.journalRoot,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
      sleep: () => {},
    });
    assert.throws(
      () => acquireSandboxLifecycleLease(undefined, {
        journalRoot: fx.journalRoot,
        keyRoot: other.keyRoot,
        resultRoot: fx.resultRoot,
        worktreePath: fx.worktreePath,
      }),
      /runtime non initialisé ou verrou absent/,
    );
    assert.throws(
      () => acquireSandboxLifecycleLease(undefined, {
        journalRoot: fx.journalRoot,
        keyRoot: fx.keyRoot,
        resultRoot: other.resultRoot,
        worktreePath: fx.worktreePath,
      }),
      /runtime non initialisé ou verrou absent/,
    );
    assert.equal(getSandboxLifecycleActiveCount(), 0);
  } finally {
    fx.cleanup();
    other.cleanup();
  }
});

test("le bail refuse une racine runtime imbriquée dans le worktree du run", LINUX_FLOCK, async () => {
  const fx = fixture();
  try {
    await initializeSandboxLifecycleRuntime({
      daemon: fx.boundary,
      run: okRunner(),
      journalRoot: fx.journalRoot,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
      sleep: () => {},
    });
    assert.throws(
      () => acquireSandboxLifecycleLease(undefined, {
        journalRoot: fx.journalRoot,
        keyRoot: fx.keyRoot,
        resultRoot: fx.resultRoot,
        worktreePath: fx.root,
      }),
      /racine runtime liée au worktree/,
    );
  } finally {
    fx.cleanup();
  }
});

test("un signal déjà annulé interdit l'ouverture d'un bail", LINUX_FLOCK, async () => {
  const fx = fixture();
  try {
    await initializeSandboxLifecycleRuntime({
      daemon: fx.boundary,
      run: okRunner(),
      journalRoot: fx.journalRoot,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
      sleep: () => {},
    });
    const controller = new AbortController();
    controller.abort();
    assert.throws(
      () => acquireSandboxLifecycleLease(controller.signal, undefined),
      /exécution déjà annulée/,
    );
  } finally {
    fx.cleanup();
  }
});

test("une annulation externe propage l'abort au signal du bail", LINUX_FLOCK, async () => {
  const fx = fixture();
  try {
    const controller = new AbortController();
    await initializeSandboxLifecycleRuntime({
      daemon: fx.boundary,
      run: okRunner(),
      journalRoot: fx.journalRoot,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
      sleep: () => {},
    });
    const lease = acquireSandboxLifecycleLease(controller.signal, {
      journalRoot: fx.journalRoot,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
      worktreePath: fx.worktreePath,
    });
    assert.equal(lease.signal.aborted, false);
    controller.abort(new Error("arrêt demandé"));
    assert.equal(lease.signal.aborted, true);
    lease.release();
  } finally {
    fx.cleanup();
  }
});

test("une identité runtime différente est refusée après initialisation", LINUX_FLOCK, async () => {
  const fx = fixture();
  const other = fixture();
  try {
    await initializeSandboxLifecycleRuntime({
      daemon: fx.boundary,
      run: okRunner(),
      journalRoot: fx.journalRoot,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
      sleep: () => {},
    });
    await assert.rejects(
      () => initializeSandboxLifecycleRuntime({
        daemon: fx.boundary,
        run: okRunner(),
        journalRoot: fx.journalRoot,
        keyRoot: other.keyRoot,
        resultRoot: fx.resultRoot,
        sleep: () => {},
      }),
      /identité runtime modifiée après initialisation/,
    );
  } finally {
    fx.cleanup();
    other.cleanup();
  }
});

test("une seconde initialisation identique réutilise le rapport du boot", LINUX_FLOCK, async () => {
  const fx = fixture();
  try {
    const first = await initializeSandboxLifecycleRuntime({
      daemon: fx.boundary,
      run: okRunner(),
      journalRoot: fx.journalRoot,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
      sleep: () => {},
    });
    const second = await initializeSandboxLifecycleRuntime({
      daemon: fx.boundary,
      run: okRunner(),
      journalRoot: fx.journalRoot,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
      sleep: () => {},
    });
    assert.deepEqual(second, first);
    assert.equal(second.clean, true);
  } finally {
    fx.cleanup();
  }
});

test("un engine courant différent de l'epoch publié refuse le boot", async () => {
  const fx = fixture();
  try {
    await assert.rejects(
      () => initializeSandboxLifecycleRuntime({
        daemon: fx.boundary,
        run: () => ({ status: 0, stdout: '"boby-autre-engine-999"', stderr: "" }),
        journalRoot: fx.journalRoot,
        keyRoot: fx.keyRoot,
        resultRoot: fx.resultRoot,
        sleep: () => {},
      }),
      /engine courant différent de l'epoch publié/,
    );
  } finally {
    fx.cleanup();
  }
});

test("une seconde liaison au MÊME daemon repasse la garde d'identité sans dériver", LINUX_FLOCK, async () => {
  // La garde « daemon changé pendant le run » compare le daemon_id DÉJÀ
  // journalisé à celui du runner. À la première liaison, le journal porte
  // encore `daemon_id: null` : la comparaison d'identité n'est jamais
  // exercée. Une seconde liaison — cas réel d'un bail re-lié au cours d'un
  // run — la fait porter, avec un daemon_id non nul cette fois.
  const fx = fixture();
  try {
    const lease = await bootedLease(fx);
    const journalPath = join(fx.journalRoot, `${lease.runId}.json`);

    lease.bindDaemon(okRunner());
    const first = JSON.parse(readFileSync(journalPath, "utf8")) as Record<string, unknown>;
    assert.equal(first.daemon_id, ENGINE_ID);
    assert.equal(first.daemon_epoch, INVOCATION);

    // Le daemon rendu est le MÊME engine que celui de l'epoch : la garde
    // d'identité doit constater l'égalité et laisser passer.
    assert.doesNotThrow(() => lease.bindDaemon(okRunner()));

    // Preuve d'effet : le journal est rigoureusement inchangé — aucune
    // dérive d'identité de daemon n'a été enregistrée.
    const second = JSON.parse(readFileSync(journalPath, "utf8")) as Record<string, unknown>;
    assert.deepEqual(second, first);
    // Et le runtime reste sain : aucun taint, aucun abort du bail.
    assert.equal(lease.signal.aborted, false);
    assert.equal(getSandboxLifecycleState(), "ready");
    assert.equal(getSandboxLifecycleActiveCount(), 1);

    // Le bail reste pleinement utilisable après la re-liaison.
    const result = lease.runDockerCommand(["ps", "-aq"], okRunner("apres-reliaison"));
    assert.equal(result.transportUnknown, false);
    assert.equal(result.stdout.trim(), "apres-reliaison");

    lease.markClean();
    lease.release();
    assert.equal(getSandboxLifecycleActiveCount(), 0);
  } finally {
    fx.cleanup();
  }
});
