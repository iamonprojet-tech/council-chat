// Gardes du cycle de vie sandbox jamais mises en échec par les suites
// existantes : résidu local au moment de `markClean`, opérations runtime
// tentées avec un run actif, divergence d'identité daemon pendant la liaison,
// handler de taint défaillant, et ré-initialisation après taint.
//
// Aucun daemon Docker : la frontière daemon entre par le point d'injection
// produit (`daemon` + `run`), comme dans `sandbox_lifecycle_lease.test.ts`.
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import {
  acquireSandboxLifecycleLease,
  getSandboxLifecycleState,
  initializeSandboxLifecycleRuntime,
  probeSandboxLifecycleResidues,
  reconcileSandboxLifecycleResidues,
  releaseSandboxLifecycleRuntimeLock,
  resetSandboxLifecycleForTests,
  setSandboxLifecycleTaintHandler,
  type SandboxLifecycleTaintEvent,
} from "./sandbox_lifecycle.ts";
import { linuxOnly } from "../test_helpers/linux_only.ts";
const LINUX_FLOCK = linuxOnly("flock(1) util-linux — verrou runtime du lifecycle sandbox");

const ENGINE_ID = "boby-guards-test-engine-01";
const INVOCATION = "0123456789abcdef0123456789abcdef";
const ENGINE_ID_B = "boby-guards-test-engine-02";
const INVOCATION_B = "fedcba9876543210fedcba9876543210";

afterEach(async () => {
  setSandboxLifecycleTaintHandler(null);
  try {
    await releaseSandboxLifecycleRuntimeLock();
  } catch {
    /* un test prouve justement le refus ; le reset ci-dessous ferme tout */
  }
  resetSandboxLifecycleForTests();
});

interface Epoch {
  version: 1;
  invocation_id: string;
  engine_id: string;
  docker_root_dir: string;
  endpoint_sha256: string;
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "boby-lifecycle-guards-"));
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
  const writeEpoch = (patch: Partial<Epoch> = {}): void => {
    writeFileSync(epochFile, `${JSON.stringify({ ...epoch, ...patch })}\n`, { mode: 0o600 });
  };
  writeEpoch();
  return {
    root,
    journalRoot: join(root, "sandbox-runtime"),
    // Seconde racine légale (basename imposé), hors worktree : sert à prouver
    // qu'un second boot ne peut pas déplacer le verrou runtime.
    journalRoot2: join(root, "autre", "sandbox-runtime"),
    keyRoot: join(root, "sandbox-gw-tmp"),
    resultRoot: join(root, "sandbox-results"),
    worktreePath,
    writeEpoch,
    boundary: {
      endpointSha256,
      readEpoch: () => JSON.parse(readFileSync(epochFile, "utf8")) as Epoch,
    },
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

type Fixture = ReturnType<typeof fixture>;

function okRunner(engineId = ENGINE_ID) {
  return (args: string[]) => (args[0] === "info"
    ? { status: 0, stdout: `"${engineId}"\n`, stderr: "" }
    : { status: 0, stdout: "", stderr: "" });
}

async function bootedLease(fx: Fixture) {
  const boot = await initializeSandboxLifecycleRuntime({
    daemon: fx.boundary,
    run: okRunner(),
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

test("markClean refuse un fichier-clé ou un courier du run encore présents", LINUX_FLOCK, async () => {
  const fx = fixture();
  try {
    const lease = await bootedLease(fx);
    lease.bindDaemon(okRunner());

    // 1. Le dossier de clé exact du run subsiste : la fin n'est pas prouvée.
    const keyDir = join(fx.keyRoot, `sgw-${lease.runId}`);
    mkdirSync(keyDir, { recursive: true, mode: 0o700 });
    assert.throws(() => lease.markClean(), /fichier-clé du run encore présent/);
    rmSync(keyDir, { recursive: true, force: true });

    // 2. Le courier du run subsiste sous le même identifiant.
    const activeDir = join(fx.resultRoot, "active");
    mkdirSync(activeDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(activeDir, ".boby-run-id"), `${lease.runId}\n`, { mode: 0o600 });
    assert.throws(() => lease.markClean(), /courier du run encore présent/);

    // 3. Un courier appartenant à un AUTRE run ne bloque pas ce run-ci.
    writeFileSync(join(activeDir, ".boby-run-id"), `${"f".repeat(32)}\n`, { mode: 0o600 });
    assert.doesNotThrow(() => lease.markClean());
    lease.release();
  } finally {
    fx.cleanup();
  }
});

test("aucune opération runtime n'est permise tant qu'un run est actif", LINUX_FLOCK, async () => {
  const fx = fixture();
  try {
    const lease = await bootedLease(fx);
    const opts = {
      daemon: fx.boundary,
      run: okRunner(),
      journalRoot: fx.journalRoot,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
      sleep: () => {},
    };
    assert.throws(() => reconcileSandboxLifecycleResidues(opts), /avec run actif/);
    assert.throws(() => probeSandboxLifecycleResidues(opts), /avec run actif/);
    await assert.rejects(() => releaseSandboxLifecycleRuntimeLock(), /avec run actif/);
    assert.throws(() => resetSandboxLifecycleForTests(), /avec run actif/);

    // Une fois le run relâché, les mêmes opérations redeviennent possibles.
    lease.markClean();
    lease.release();
    assert.doesNotThrow(() => probeSandboxLifecycleResidues(opts));
  } finally {
    fx.cleanup();
  }
});

test("bindDaemon refuse un moteur usurpé à epoch inchangé", LINUX_FLOCK, async () => {
  const fx = fixture();
  const lease = await bootedLease(fx);
  try {
    // L'epoch relu est identique, mais `docker info` annonce un AUTRE moteur :
    // la liaison est causalement impossible, le runtime se ferme.
    assert.throws(
      () => lease.bindDaemon(okRunner("moteur-usurpe")),
      /daemon changé pendant la liaison/,
    );
    assert.equal(getSandboxLifecycleState(), "tainted");
    assert.equal(lease.signal.aborted, true);
  } finally {
    lease.release();
    fx.cleanup();
  }
});

test("un handler de taint défaillant ne masque ni la fermeture ni l'abandon du run", LINUX_FLOCK, async () => {
  const fx = fixture();
  try {
    setSandboxLifecycleTaintHandler(() => {
      throw new Error("observateur en panne");
    });
    const lease = await bootedLease(fx);
    assert.doesNotThrow(() => lease.taint({
      kind: "docker-command-unknown", status: null, signal: null, error: "perte de preuve",
    }));
    assert.equal(getSandboxLifecycleState(), "tainted");
    assert.equal(lease.signal.aborted, true);
    lease.release();
  } finally {
    fx.cleanup();
  }
});

test("seule la première cause de taint atteint l'observateur, chaque run garde la sienne", LINUX_FLOCK, async () => {
  const fx = fixture();
  try {
    const events: SandboxLifecycleTaintEvent[] = [];
    setSandboxLifecycleTaintHandler((event) => {
      events.push(event);
    });
    const first = await bootedLease(fx);
    const second = acquireSandboxLifecycleLease(undefined, {
      journalRoot: fx.journalRoot,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
      worktreePath: fx.worktreePath,
    });

    first.taint({ kind: "docker-command-unknown", status: null, signal: null, error: "première cause" });
    second.taint({ kind: "docker-mutation-failed", status: 125, signal: null, error: "seconde cause" });

    // Le taint runtime est global et irréversible : il retient la 1re cause.
    assert.equal(events.length, 1);
    assert.equal(events[0]!.kind, "docker-command-unknown");
    assert.equal(events[0]!.runId, first.runId);
    // Les deux runs sont pourtant abandonnés, chacun avec sa cause locale.
    assert.equal(first.signal.aborted, true);
    assert.equal(second.signal.aborted, true);
    assert.throws(() => second.markClean(), /docker-mutation-failed|tainted/);
    first.release();
    second.release();
  } finally {
    fx.cleanup();
  }
});

test("après un taint, la ré-initialisation ne relance aucune commande Docker", LINUX_FLOCK, async () => {
  const fx = fixture();
  try {
    const lease = await bootedLease(fx);
    lease.taint({ kind: "docker-command-unknown", status: null, signal: null, error: "perte" });
    lease.release();

    const dockerCalls: string[][] = [];
    const counting = (args: string[]) => {
      dockerCalls.push(args);
      return okRunner()(args);
    };
    const again = await initializeSandboxLifecycleRuntime({
      daemon: fx.boundary,
      run: counting,
      journalRoot: fx.journalRoot,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
      sleep: () => {},
    });
    assert.equal(again.clean, false);
    assert.match(String(again.reason), /tainted/);
    // Seule l'identité du daemon est relue ; aucune réconciliation, aucune
    // mutation Docker n'est rejouée sur un runtime déjà fermé.
    assert.deepEqual(dockerCalls.map((args) => args[0]), ["info"]);
  } finally {
    fx.cleanup();
  }
});

// --- Fenêtre de microtâches du boot -----------------------------------------
// `initializeSandboxLifecycleRuntime` ne verrouille rien dans son corps
// synchrone : elle pose une microtâche (l.1054) qui appellera
// `acquireRuntimeLock`. `releaseSandboxLifecycleRuntimeLock` a un corps
// entièrement synchrone qui remet `runtimeInitPromise`/`runtimeIdentity` à
// null. Entre les deux, deux boots peuvent donc se retrouver en file d'attente
// simultanément. Les trois appels DOIVENT rester dans le même bloc synchrone.

test("un second boot concurrent ne peut pas déplacer le verrou runtime", LINUX_FLOCK, async () => {
  const fx = fixture();
  try {
    const base = {
      daemon: fx.boundary,
      run: okRunner(),
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
      sleep: () => {},
    };
    const first = initializeSandboxLifecycleRuntime({ ...base, journalRoot: fx.journalRoot });
    const released = releaseSandboxLifecycleRuntimeLock(); // corps synchrone : purge avant que M1 ne tourne
    const second = initializeSandboxLifecycleRuntime({ ...base, journalRoot: fx.journalRoot2 });
    const secondRejected = assert.rejects(second, /racine lock modifiée/);

    assert.deepEqual(await first, { clean: true });
    await secondRejected;
    await released;

    // Le refus ne dégrade pas le runtime déjà verrouillé…
    assert.equal(getSandboxLifecycleState(), "ready");
    // …et aucun second verrou n'a été ouvert sous l'autre racine.
    assert.equal(existsSync(join(fx.journalRoot, "runtime.lock")), true);
    assert.equal(existsSync(join(fx.journalRoot2, "runtime.lock")), false);
  } finally {
    fx.cleanup();
  }
});

test("un second boot concurrent sur la même racine réutilise le verrou sans rejouer la réconciliation", LINUX_FLOCK, async () => {
  const fx = fixture();
  try {
    const callsFirst: string[][] = [];
    const callsSecond: string[][] = [];
    const countingRunner = (sink: string[][]) => (args: string[]) => {
      sink.push(args);
      return okRunner()(args);
    };
    const base = { daemon: fx.boundary, keyRoot: fx.keyRoot, resultRoot: fx.resultRoot, sleep: () => {} };
    const first = initializeSandboxLifecycleRuntime({
      ...base, journalRoot: fx.journalRoot, run: countingRunner(callsFirst),
    });
    const released = releaseSandboxLifecycleRuntimeLock();
    const second = initializeSandboxLifecycleRuntime({
      ...base, journalRoot: fx.journalRoot, run: countingRunner(callsSecond),
    });

    assert.deepEqual(await first, { clean: true });
    // Pas de champ `reason` : c'est la branche `state === "ready"` du ternaire.
    assert.deepEqual(await second, { clean: true });
    await released;

    // Le premier boot a bien réconcilié (sonde de résidus Docker jouée)…
    assert.ok(callsFirst.some((args) => args[0] === "ps"));
    // …le second n'a relu que l'identité du daemon : verrou réentrant, aucune
    // seconde réconciliation, aucune mutation Docker rejouée.
    assert.deepEqual(callsSecond.map((args) => args[0]), ["info"]);
    assert.equal(getSandboxLifecycleState(), "ready");
  } finally {
    fx.cleanup();
  }
});

test("un second boot concurrent reporte l'état fermé du runtime sans le rejouer", LINUX_FLOCK, async () => {
  const fx = fixture();
  try {
    // `docker ps` annonce une ressource résiduelle : la réconciliation du
    // premier boot échoue et laisse le runtime `degraded`.
    const residueRunner = (args: string[]) => {
      if (args[0] === "info") return { status: 0, stdout: `"${ENGINE_ID}"\n`, stderr: "" };
      if (args[0] === "ps") return { status: 0, stdout: "abcdefabcdef\n", stderr: "" };
      return { status: 0, stdout: "", stderr: "" };
    };
    const base = {
      daemon: fx.boundary,
      run: residueRunner,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
      sleep: () => {},
    };
    const first = initializeSandboxLifecycleRuntime({ ...base, journalRoot: fx.journalRoot });
    const released = releaseSandboxLifecycleRuntimeLock();
    const second = initializeSandboxLifecycleRuntime({ ...base, journalRoot: fx.journalRoot });

    const firstReport = await first;
    assert.equal(firstReport.clean, false);
    assert.match(String(firstReport.reason), /ressource Docker résiduelle \(boby\.sandbox\.managed=1\)/);
    // Branche `state !== "ready"` du même ternaire : le second boot ne relance
    // rien, il reporte l'état fermé.
    assert.deepEqual(await second, { clean: false, reason: "runtime degraded" });
    await released;

    assert.equal(getSandboxLifecycleState(), "degraded");
    // Runtime fermé : aucun bail ne peut être ouvert.
    assert.throws(
      () => acquireSandboxLifecycleLease(undefined, {
        journalRoot: fx.journalRoot,
        keyRoot: fx.keyRoot,
        resultRoot: fx.resultRoot,
        worktreePath: fx.worktreePath,
      }),
      /sandbox lifecycle indisponible \(degraded\)/,
    );
  } finally {
    fx.cleanup();
  }
});

test("bindDaemon refuse de relier un run à un second moteur (daemon_id du journal figé)", LINUX_FLOCK, async () => {
  const fx = fixture();
  try {
    // La frontière injectée MÉMORISE son epoch : `initializeSandboxLifecycleRuntime`
    // stocke `boundary.readEpoch()` par référence (l.1020 -> l.1035), sans clone
    // ni gel. Les gardes d'epoch comparent alors l'objet à lui-même ; seul
    // `daemon_id`, capturé par VALEUR au premier bind et persisté dans le
    // journal, détecte le changement de moteur sous le run.
    const live = fx.boundary.readEpoch();
    const boundary = { endpointSha256: fx.boundary.endpointSha256, readEpoch: () => live };
    const boot = await initializeSandboxLifecycleRuntime({
      daemon: boundary,
      run: okRunner(),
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
    lease.bindDaemon(okRunner());
    const journalPath = join(fx.journalRoot, `${lease.runId}.json`);
    assert.equal(JSON.parse(readFileSync(journalPath, "utf8")).daemon_id, ENGINE_ID);

    // Le daemon dédié a changé d'identité pendant le run.
    Object.assign(live, { engine_id: ENGINE_ID_B, invocation_id: INVOCATION_B });

    assert.throws(
      () => lease.bindDaemon(okRunner(ENGINE_ID_B)),
      /daemon changé pendant le run/,
    );

    // Le journal n'a pas été réécrit : la seconde liaison n'a rien persisté.
    const journal = JSON.parse(readFileSync(journalPath, "utf8"));
    assert.equal(journal.daemon_id, ENGINE_ID);
    assert.equal(journal.daemon_epoch, INVOCATION);
    // Écart de comportement figé : contrairement aux autres refus de liaison,
    // celui-ci ne taint PAS le runtime et n'abandonne pas le run.
    assert.equal(getSandboxLifecycleState(), "ready");
    assert.equal(lease.signal.aborted, false);
    lease.release();
  } finally {
    fx.cleanup();
  }
});
