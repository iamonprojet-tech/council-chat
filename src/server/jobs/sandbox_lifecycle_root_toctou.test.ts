// Fenêtre TOCTOU de `ensurePrivateRoot` : entre `mkdirSync(canonical)` et
// `lstatSync(canonical)`, un processus concurrent peut permuter la racine
// journal fraîchement créée en lien symbolique vers un VRAI répertoire.
//
// Aucune attaque par l'API publique n'ouvre cette fenêtre (mesuré) :
//   - racine = lien vers un répertoire  -> `canonicalProspectivePath` résout le
//     lien, `canonical` est la cible réelle, la garde ne tire pas ;
//   - racine = lien pendouillant        -> `mkdirSync` échoue en ENOENT ;
//   - racine = fichier                  -> `mkdirSync` échoue en EEXIST.
// Le seul état qui franchit `mkdirSync` et déclenche la garde est « canonical
// est un lien vers un répertoire », état qui ne peut apparaître qu'APRÈS le
// `mkdirSync`. On le matérialise avec UNE seule injection pass-through
// (test_helpers/fs_toctou_shim.mjs), scopée au seul module sous test par un
// hook de résolution — la vraie primitive `mkdirSync` est toujours appelée.
//
// Aucun daemon Docker : la frontière daemon entre par le point d'injection
// produit (`daemon` + `run`), comme dans `sandbox_lifecycle_guards.test.ts`.
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { linuxOnly } from "../test_helpers/linux_only.ts";
const LINUX_FLOCK = linuxOnly("flock(1) util-linux — verrou runtime du lifecycle sandbox");

// Le hook DOIT être posé avant le premier chargement du module sous test :
// l'import est donc dynamique.
register("./test_helpers/fs_toctou_resolve_hook.mjs", import.meta.url);
const lifecycle = await import("./sandbox_lifecycle.ts");

const ENGINE_ID = "boby-toctou-test-engine-01";
const INVOCATION = "0123456789abcdef0123456789abcdef";

// `globalThis` n'a pas de signature d'index : vue typée LOCALE au fichier, pour
// ne pas élargir le type global du projet entier au profit d'un seul test.
const toctouGlobal = globalThis as typeof globalThis & {
  __bobySandboxRootToctou: string | null;
};

afterEach(async () => {
  toctouGlobal.__bobySandboxRootToctou = null;
  try {
    await lifecycle.releaseSandboxLifecycleRuntimeLock();
  } catch {
    /* rien à libérer : le boot a échoué avant le verrou */
  }
  lifecycle.resetSandboxLifecycleForTests();
});

function fixture() {
  // `realpathSync` : `canonicalProspectivePath` canonicalise l'ancêtre existant,
  // on veut que `canonical === journalRoot` littéralement.
  const root = realpathSync(mkdtempSync(join(tmpdir(), "boby-lifecycle-toctou-")));
  const dataRoot = join(root, "data");
  mkdirSync(dataRoot, { recursive: true, mode: 0o700 });
  const worktreePath = join(root, "worktree");
  mkdirSync(worktreePath, { recursive: true, mode: 0o700 });
  const socket = join(root, "boby-docker", "docker.sock");
  const endpointSha256 = createHash("sha256").update(`unix://${socket}`).digest("hex");
  const epochFile = join(root, "epoch.json");
  writeFileSync(epochFile, `${JSON.stringify({
    version: 1,
    invocation_id: INVOCATION,
    engine_id: ENGINE_ID,
    docker_root_dir: dataRoot,
    endpoint_sha256: endpointSha256,
  })}\n`, { mode: 0o600 });
  return {
    root,
    worktreePath,
    journalRoot: join(root, "sandbox-runtime"),
    keyRoot: join(root, "sandbox-gw-tmp"),
    resultRoot: join(root, "sandbox-results"),
    boundary: {
      endpointSha256,
      readEpoch: () => JSON.parse(readFileSync(epochFile, "utf8")),
    },
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function okRunner(engineId = ENGINE_ID) {
  return (args: string[]) => (args[0] === "info"
    ? { status: 0, stdout: `"${engineId}"\n`, stderr: "" }
    : { status: 0, stdout: "", stderr: "" });
}

test("racine journal permutée en lien symbolique pendant mkdirSync", async () => {
  const fx = fixture();
  try {
    // Cible du futur lien : un VRAI répertoire (sinon `mkdirSync` échouerait en
    // ENOENT avant même d'atteindre la garde).
    const target = `${fx.journalRoot}-cible`;
    mkdirSync(target, { recursive: true, mode: 0o700 });
    // Armement de l'unique fenêtre, sur le chemin exact.
    toctouGlobal.__bobySandboxRootToctou = fx.journalRoot;

    await assert.rejects(
      lifecycle.initializeSandboxLifecycleRuntime({
        daemon: fx.boundary,
        run: okRunner(),
        journalRoot: fx.journalRoot,
        keyRoot: fx.keyRoot,
        resultRoot: fx.resultRoot,
        sleep: () => {},
      }),
      /racine journal non canonique/,
    );

    // La mutation externe a bien eu lieu (une seule fois) et le runtime a refusé
    // de s'initialiser dessus : pas de verrou, pas de owner-id sous la cible.
    assert.equal(toctouGlobal.__bobySandboxRootToctou, null);
    const info = lstatSync(fx.journalRoot);
    assert.equal(info.isSymbolicLink(), true);
    assert.equal(info.isDirectory(), false);
    assert.equal(realpathSync(fx.journalRoot), target);
    assert.equal(lifecycle.getSandboxLifecycleState(), "ready");
    // Et la racine permutée reste refusée en aval : `assertRuntimeRoot` résout
    // désormais le lien et voit un basename étranger, donc aucun bail ne peut
    // être ouvert sur la cible substituée.
    assert.throws(
      () => lifecycle.acquireSandboxLifecycleLease(undefined, {
        journalRoot: fx.journalRoot,
        keyRoot: fx.keyRoot,
        resultRoot: fx.resultRoot,
        worktreePath: fx.worktreePath,
      }),
      /racine sandbox-runtime invalide/,
    );
  } finally {
    fx.cleanup();
  }
});

test("hors armement, le shim reste un pass-through : le boot est nominal", LINUX_FLOCK, async () => {
  const fx = fixture();
  try {
    const boot = await lifecycle.initializeSandboxLifecycleRuntime({
      daemon: fx.boundary,
      run: okRunner(),
      journalRoot: fx.journalRoot,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
      sleep: () => {},
    });
    assert.deepEqual(boot, { clean: true });
    assert.equal(lstatSync(fx.journalRoot).isDirectory(), true);
    assert.equal(lstatSync(fx.journalRoot).isSymbolicLink(), false);
  } finally {
    fx.cleanup();
  }
});
