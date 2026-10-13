/**
 * Réconciliation des résidus de run sandbox — journaux, clés et courier actif.
 *
 * Frontière daemon injectée uniquement (`daemon` + `run`), aucun daemon Docker
 * vivant requis. `sandboxDockerDaemonBoundaryFromEnv` n'est ni appelée ni
 * modifiée : elle continue de refuser ces racines de test.
 */
import { strict as assert } from "node:assert";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import {
  probeSandboxLifecycleResidues,
  reconcileSandboxLifecycleResidues,
  releaseSandboxLifecycleRuntimeLock,
  resetSandboxLifecycleForTests,
  strictCleanupSandboxRun,
} from "./sandbox_lifecycle.ts";

const ENGINE_ID = "boby-residue-test-engine";
const INVOCATION = "0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f";
const OLD_INVOCATION = "1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a";

afterEach(async () => {
  await releaseSandboxLifecycleRuntimeLock();
  resetSandboxLifecycleForTests();
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "boby-residue-"));
  const dataRoot = join(root, "data");
  mkdirSync(dataRoot, { recursive: true, mode: 0o700 });
  const socket = join(root, "boby-docker", "docker.sock");
  const endpointSha256 = createHash("sha256").update(`unix://${socket}`).digest("hex");
  const journalRoot = join(root, "sandbox-runtime");
  const keyRoot = join(root, "sandbox-gw-tmp");
  const resultRoot = join(root, "sandbox-results");
  mkdirSync(journalRoot, { recursive: true, mode: 0o700 });
  mkdirSync(keyRoot, { recursive: true, mode: 0o700 });
  mkdirSync(resultRoot, { recursive: true, mode: 0o700 });
  return {
    root,
    journalRoot,
    keyRoot,
    resultRoot,
    endpointSha256,
    epoch: {
      version: 1 as const,
      invocation_id: INVOCATION,
      engine_id: ENGINE_ID,
      docker_root_dir: dataRoot,
      endpoint_sha256: endpointSha256,
    },
    boundary: {
      endpointSha256,
      readEpoch: () => ({
        version: 1 as const,
        invocation_id: INVOCATION,
        engine_id: ENGINE_ID,
        docker_root_dir: dataRoot,
        endpoint_sha256: endpointSha256,
      }),
    },
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

type Fixture = ReturnType<typeof fixture>;

/** Journal de run résiduel, écrit tel que le produirait un crash. */
function writeJournal(
  fx: Fixture,
  overrides: Record<string, unknown> = {},
): { runId: string; ownerId: string; path: string } {
  const ownerPath = join(fx.journalRoot, "owner-id");
  if (!existsSync(ownerPath)) {
    writeFileSync(ownerPath, `${randomBytes(16).toString("hex")}\n`, { mode: 0o600 });
  }
  const ownerId = readFileSync(ownerPath, "utf8").trim();
  const runId = randomBytes(16).toString("hex");
  const path = join(fx.journalRoot, `${runId}.json`);
  writeFileSync(path, `${JSON.stringify({
    version: 2,
    run_id: runId,
    owner_id: ownerId,
    created_at: new Date().toISOString(),
    key_root: fx.keyRoot,
    result_root: fx.resultRoot,
    daemon_id: ENGINE_ID,
    daemon_epoch: OLD_INVOCATION,
    daemon_endpoint_sha256: fx.endpointSha256,
    ...overrides,
  })}\n`, { mode: 0o600 });
  return { runId, ownerId, path };
}

function emptyDocker(args: string[]): { status: number; stdout: string; stderr: string } {
  return args[0] === "info"
    ? { status: 0, stdout: `"${ENGINE_ID}"\n`, stderr: "" }
    : { status: 0, stdout: "", stderr: "" };
}

function reconcile(fx: Fixture, run = emptyDocker) {
  return reconcileSandboxLifecycleResidues({
    daemon: fx.boundary,
    run,
    journalRoot: fx.journalRoot,
    keyRoot: fx.keyRoot,
    resultRoot: fx.resultRoot,
    sleep: () => {},
  });
}

test("un run fencé par un epoch éteint voit clé et courier actif supprimés", () => {
  const fx = fixture();
  try {
    const { runId } = writeJournal(fx);
    const keyDir = join(fx.keyRoot, `sgw-${runId}`);
    mkdirSync(keyDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(keyDir, "gateway.key"), "clé résiduelle\n", { mode: 0o600 });
    const activeDir = join(fx.resultRoot, "active");
    mkdirSync(activeDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(activeDir, ".boby-run-id"), `${runId}\n`, { mode: 0o600 });

    const result = reconcile(fx);
    assert.equal(result.clean, true, result.reason);
    assert.equal(existsSync(keyDir), false);
    assert.equal(existsSync(activeDir), false);
    assert.deepEqual(
      readdirSync(fx.journalRoot).filter((name) => name.endsWith(".json")),
      [],
    );
  } finally {
    fx.cleanup();
  }
});

test("un courier actif appartenant à un AUTRE run n'est jamais supprimé", () => {
  const fx = fixture();
  try {
    writeJournal(fx);
    const activeDir = join(fx.resultRoot, "active");
    mkdirSync(activeDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(activeDir, ".boby-run-id"), `${"9".repeat(32)}\n`, { mode: 0o600 });

    const result = reconcile(fx);
    assert.equal(result.clean, false);
    assert.match(result.reason ?? "", /courier active résiduel détecté/);
    assert.equal(existsSync(join(activeDir, ".boby-run-id")), true);
  } finally {
    fx.cleanup();
  }
});

test("un marker de courier actif non fiable ferme le runtime sans rien supprimer", () => {
  const fx = fixture();
  try {
    const { runId } = writeJournal(fx);
    const activeDir = join(fx.resultRoot, "active");
    mkdirSync(activeDir, { recursive: true, mode: 0o700 });
    mkdirSync(join(activeDir, ".boby-run-id"), { recursive: true, mode: 0o700 });

    const result = reconcile(fx);
    assert.equal(result.clean, false);
    assert.match(result.reason ?? "", /marker active non fiable/);
    assert.equal(existsSync(join(activeDir, ".boby-run-id")), true);
    assert.equal(existsSync(join(fx.journalRoot, `${runId}.json`)), true);
  } finally {
    fx.cleanup();
  }
});

test("un run jamais lié au daemon refuse tout résidu local ou Docker", () => {
  const fx = fixture();
  try {
    const { runId } = writeJournal(fx, { daemon_id: null, daemon_epoch: null });
    const keyDir = join(fx.keyRoot, `sgw-${runId}`);
    mkdirSync(keyDir, { recursive: true, mode: 0o700 });

    const result = reconcile(fx);
    assert.equal(result.clean, false);
    assert.match(result.reason ?? "", /résidu impossible avant liaison daemon/);
    assert.equal(existsSync(keyDir), true);
    assert.equal(existsSync(join(fx.journalRoot, `${runId}.json`)), true);
  } finally {
    fx.cleanup();
  }
});

test("un run jamais lié au daemon et sans résidu voit son journal purgé", () => {
  const fx = fixture();
  try {
    const { runId } = writeJournal(fx, { daemon_id: null, daemon_epoch: null });
    const result = reconcile(fx);
    assert.equal(result.clean, true, result.reason);
    assert.equal(existsSync(join(fx.journalRoot, `${runId}.json`)), false);
  } finally {
    fx.cleanup();
  }
});

test("un journal encore lié à l'epoch actif exige un reset au lieu d'un nettoyage", () => {
  const fx = fixture();
  try {
    const { runId } = writeJournal(fx, { daemon_epoch: INVOCATION });
    const result = reconcile(fx);
    assert.equal(result.clean, false);
    assert.match(result.reason ?? "", new RegExp(`run ${runId} lié à l'epoch actif`));
    assert.equal(existsSync(join(fx.journalRoot, `${runId}.json`)), true);
  } finally {
    fx.cleanup();
  }
});

test("un journal signé par un autre endpoint Docker ferme le runtime", () => {
  const fx = fixture();
  try {
    writeJournal(fx, { daemon_endpoint_sha256: "b".repeat(64) });
    const result = reconcile(fx);
    assert.equal(result.clean, false);
    assert.match(result.reason ?? "", /endpoint Docker différent du journal/);
  } finally {
    fx.cleanup();
  }
});

test("un journal dont l'identité ne tient pas est refusé avant toute mutation", () => {
  for (const [label, overrides] of [
    ["daemon_id hors format", { daemon_id: "x" }],
    ["daemon_epoch hors format", { daemon_epoch: "pas-un-epoch" }],
    ["liaison partielle", { daemon_id: ENGINE_ID, daemon_epoch: null }],
    ["endpoint hors format", { daemon_endpoint_sha256: "trop-court" }],
    ["date invalide", { created_at: "hier" }],
  ] as const) {
    const fx = fixture();
    try {
      writeJournal(fx, overrides as Record<string, unknown>);
      const result = reconcile(fx);
      assert.equal(result.clean, false, label);
      assert.match(result.reason ?? "", /identité journal invalide/, label);
    } finally {
      fx.cleanup();
      resetSandboxLifecycleForTests();
    }
  }
});

test("un journal non JSON ou lisible par des tiers est refusé", () => {
  const fx = fixture();
  try {
    const { path } = writeJournal(fx);
    writeFileSync(path, "{ pas du json\n", { mode: 0o600 });
    assert.match(reconcile(fx).reason ?? "", /journal JSON invalide/);
    resetSandboxLifecycleForTests();

    writeJournal(fx);
    chmodSync(path, 0o644);
    assert.match(reconcile(fx).reason ?? "", /journal non fiable/);
  } finally {
    fx.cleanup();
  }
});

test("une entrée inconnue dans la racine journal ferme le runtime", () => {
  const fx = fixture();
  try {
    writeFileSync(join(fx.journalRoot, "note.txt"), "trace\n", { mode: 0o600 });
    const result = reconcile(fx);
    assert.equal(result.clean, false);
    assert.match(result.reason ?? "", /entrée inconnue dans le journal/);
  } finally {
    fx.cleanup();
  }
});

test("un epoch différent de celui attendu interrompt la réconciliation", () => {
  const fx = fixture();
  try {
    const result = reconcileSandboxLifecycleResidues({
      daemon: fx.boundary,
      run: emptyDocker,
      expectedEpoch: { ...fx.epoch, invocation_id: OLD_INVOCATION },
      journalRoot: fx.journalRoot,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
      sleep: () => {},
    });
    assert.equal(result.clean, false);
    assert.match(result.reason ?? "", /epoch changé avant réconciliation/);
  } finally {
    fx.cleanup();
  }
});

test("un engine différent de l'epoch publié interrompt la réconciliation", () => {
  const fx = fixture();
  try {
    const result = reconcile(fx, (args) => (args[0] === "info"
      ? { status: 0, stdout: '"boby-engine-etranger"', stderr: "" }
      : { status: 0, stdout: "", stderr: "" }));
    assert.equal(result.clean, false);
    assert.match(result.reason ?? "", /engine courant différent de l'epoch/);
  } finally {
    fx.cleanup();
  }
});

test("une clé résiduelle ou un journal résiduel sont détectés par le probe seul", () => {
  const fx = fixture();
  try {
    mkdirSync(join(fx.keyRoot, "sgw-abandonnee"), { recursive: true, mode: 0o700 });
    const withKey = probeSandboxLifecycleResidues({
      daemon: fx.boundary,
      run: emptyDocker,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
    });
    assert.equal(withKey.clean, false);
    assert.match(withKey.reason ?? "", /fichier-clé résiduel détecté/);
    rmSync(join(fx.keyRoot, "sgw-abandonnee"), { recursive: true, force: true });
    resetSandboxLifecycleForTests();

    writeJournal(fx);
    const withJournal = probeSandboxLifecycleResidues({
      daemon: fx.boundary,
      run: emptyDocker,
      journalRoot: fx.journalRoot,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
    });
    assert.equal(withJournal.clean, false);
    assert.match(withJournal.reason ?? "", /journal sandbox résiduel détecté/);
  } finally {
    fx.cleanup();
  }
});

test("une ressource Docker encore listée ferme le probe", () => {
  const fx = fixture();
  try {
    const result = probeSandboxLifecycleResidues({
      daemon: fx.boundary,
      run: (args) => (args[0] === "info"
        ? { status: 0, stdout: `"${ENGINE_ID}"\n`, stderr: "" }
        : { status: 0, stdout: "abcdef012345\n", stderr: "" }),
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
    });
    assert.equal(result.clean, false);
    assert.match(result.reason ?? "", /ressource Docker résiduelle/);
  } finally {
    fx.cleanup();
  }
});

test("un statut Docker non nul ferme le probe", () => {
  const fx = fixture();
  try {
    const result = probeSandboxLifecycleResidues({
      daemon: fx.boundary,
      run: (args) => (args[0] === "info"
        ? { status: 0, stdout: `"${ENGINE_ID}"\n`, stderr: "" }
        : { status: 1, stdout: "", stderr: "daemon injoignable" }),
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
    });
    assert.equal(result.clean, false);
    assert.match(result.reason ?? "", /daemon injoignable/);
  } finally {
    fx.cleanup();
  }
});

test("le nettoyage strict supprime uniquement des ressources dont l'identité est prouvée", () => {
  const runId = "a".repeat(32);
  const ownerId = "b".repeat(32);
  const suffix = `${runId.slice(0, 16)}-${createHash("sha256").update(runId).digest("hex").slice(0, 8)}`;
  const containerId = "c".repeat(12);
  const networkId = "d".repeat(12);
  const seen: string[][] = [];
  let removed = false;
  const run = (args: string[]) => {
    seen.push(args);
    if (args[0] === "ps") {
      return { status: 0, stdout: removed ? "" : `${containerId}\n`, stderr: "" };
    }
    if (args[0] === "network" && args[1] === "ls") {
      return { status: 0, stdout: removed ? "" : `${networkId}\n`, stderr: "" };
    }
    if (args[0] === "inspect") {
      return {
        status: 0,
        stderr: "",
        stdout: JSON.stringify([{
          Name: `/boby-sbox-${runId}`,
          Config: {
            Labels: {
              "boby.sandbox.managed": "1",
              "boby.sandbox.run": runId,
              "boby.sandbox.owner": ownerId,
              "boby.sandbox.kind": "cage",
            },
          },
        }]),
      };
    }
    if (args[0] === "network" && args[1] === "inspect") {
      return {
        status: 0,
        stderr: "",
        stdout: JSON.stringify([{
          Name: `boby-sgw-${suffix}-int`,
          Labels: {
            "boby.sandbox.managed": "1",
            "boby.sandbox.run": runId,
            "boby.sandbox.owner": ownerId,
            "boby.sandbox.kind": "net-int",
          },
        }]),
      };
    }
    if (args[0] === "rm" || (args[0] === "network" && args[1] === "rm")) {
      removed = true;
      return { status: 0, stdout: "", stderr: "" };
    }
    return { status: 0, stdout: "", stderr: "" };
  };
  strictCleanupSandboxRun(runId, ownerId, run, () => {});
  assert.deepEqual(seen.find((args) => args[0] === "rm"), ["rm", "-f", containerId]);
  assert.deepEqual(
    seen.find((args) => args[0] === "network" && args[1] === "rm"),
    ["network", "rm", networkId],
  );
});

test("le nettoyage strict refuse une ressource dont le nom ou les labels ne collent pas", () => {
  const runId = "e".repeat(32);
  const ownerId = "f".repeat(32);
  const run = (args: string[]) => {
    if (args[0] === "ps") return { status: 0, stdout: "0123456789ab\n", stderr: "" };
    if (args[0] === "inspect") {
      return {
        status: 0,
        stderr: "",
        stdout: JSON.stringify([{
          Name: "/conteneur-etranger",
          Config: { Labels: { "boby.sandbox.managed": "1" } },
        }]),
      };
    }
    return { status: 0, stdout: "", stderr: "" };
  };
  assert.throws(
    () => strictCleanupSandboxRun(runId, ownerId, run, () => {}),
    /identité container non prouvée/,
  );
  assert.throws(
    () => strictCleanupSandboxRun("trop-court", ownerId, run, () => {}),
    /runId invalide/,
  );
  assert.throws(
    () => strictCleanupSandboxRun(runId, "trop-court", run, () => {}),
    /ownerId invalide/,
  );
});

test("le nettoyage strict refuse un inspect illisible ou vide", () => {
  const runId = "1".repeat(32);
  const ownerId = "2".repeat(32);
  const inspecting = (stdout: string) => (args: string[]) => {
    if (args[0] === "ps") return { status: 0, stdout: "0123456789ab\n", stderr: "" };
    if (args[0] === "inspect") return { status: 0, stdout, stderr: "" };
    return { status: 0, stdout: "", stderr: "" };
  };
  assert.throws(
    () => strictCleanupSandboxRun(runId, ownerId, inspecting("pas du json"), () => {}),
    /inspect Docker non JSON/,
  );
  assert.throws(
    () => strictCleanupSandboxRun(runId, ownerId, inspecting("[]"), () => {}),
    /inspect Docker vide/,
  );
});

test("un identifiant Docker hors format arrête le nettoyage", () => {
  assert.throws(
    () => strictCleanupSandboxRun("3".repeat(32), "4".repeat(32), (args) => (
      args[0] === "ps"
        ? { status: 0, stdout: "pas-un-id!\n", stderr: "" }
        : { status: 0, stdout: "", stderr: "" }
    ), () => {}),
    /identifiant Docker invalide/,
  );
});

test("une création Docker tardive après la fenêtre de quiescence est signalée", () => {
  const runId = "5".repeat(32);
  const ownerId = "6".repeat(32);
  const containerId = "0123456789ab";
  let listings = 0;
  const run = (args: string[]) => {
    if (args[0] === "ps") {
      listings += 1;
      // 1re et 2e listes vides, puis une ressource réapparaît après la fenêtre
      // de quiescence — signature d'une création acceptée tardivement.
      return { status: 0, stdout: listings >= 3 ? `${containerId}\n` : "", stderr: "" };
    }
    if (args[0] === "inspect") {
      return {
        status: 0,
        stderr: "",
        stdout: JSON.stringify([{
          Name: `/boby-sbox-${runId}`,
          Config: {
            Labels: {
              "boby.sandbox.managed": "1",
              "boby.sandbox.run": runId,
              "boby.sandbox.owner": ownerId,
              "boby.sandbox.kind": "cage",
            },
          },
        }]),
      };
    }
    return { status: 0, stdout: "", stderr: "" };
  };
  assert.throws(
    () => strictCleanupSandboxRun(runId, ownerId, run, () => {}),
    /ressources Docker encore présentes/,
  );
  assert.ok(listings >= 4, "les deux tentatives doivent avoir listé les ressources");
});
