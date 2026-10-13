/**
 * Frontières du cycle de vie sandbox jamais franchies par les suites
 * existantes : identité locale non fiable (owner-id, lock, propriétaire de la
 * racine), frontière daemon lue depuis `process.env`, runner Docker par défaut
 * (aucun client installé), garde d'epoch autour de chaque commande, preuves
 * d'identité Docker malformées et résidus locaux non fiables.
 *
 * Aucun daemon Docker n'est requis ni contacté : soit la frontière est injectée
 * (`daemon` + `run`), soit le binaire visé est `/bin/echo` / un chemin absent.
 * Aucune socket réelle n'est ouverte, aucune ressource Docker n'est mutée.
 */
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import {
  getSandboxLifecycleState,
  initializeSandboxLifecycleRuntime,
  probeSandboxLifecycleResidues,
  reconcileSandboxLifecycleResidues,
  releaseSandboxLifecycleRuntimeLock,
  resetSandboxLifecycleForTests,
  sandboxDockerDaemonBoundaryFromEnv,
  strictCleanupSandboxRun,
  type LifecycleDockerRunner,
  type SandboxDockerDaemonEpoch,
} from "./sandbox_lifecycle.ts";

const ENGINE_ID = "boby-frontier-test-engine";
const INVOCATION = "2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b";
const OTHER_INVOCATION = "3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c";
const FENCED_INVOCATION = "4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d";

afterEach(async () => {
  try {
    await releaseSandboxLifecycleRuntimeLock();
  } catch {
    /* un test peut laisser le lock jamais acquis ; le reset ci-dessous ferme */
  }
  resetSandboxLifecycleForTests();
});

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "boby-lc-frontier-")));
  const dataRoot = join(root, "data");
  const journalRoot = join(root, "sandbox-runtime");
  const keyRoot = join(root, "sandbox-gw-tmp");
  const resultRoot = join(root, "sandbox-results");
  for (const dir of [dataRoot, journalRoot, keyRoot, resultRoot]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const socket = join(root, "boby-docker", "docker.sock");
  const endpointSha256 = createHash("sha256").update(`unix://${socket}`).digest("hex");
  const epoch: SandboxDockerDaemonEpoch = {
    version: 1,
    invocation_id: INVOCATION,
    engine_id: ENGINE_ID,
    docker_root_dir: dataRoot,
    endpoint_sha256: endpointSha256,
  };
  const epochFile = join(root, "epoch.json");
  writeFileSync(epochFile, `${JSON.stringify(epoch)}\n`, { mode: 0o600 });
  return {
    root,
    dataRoot,
    journalRoot,
    keyRoot,
    resultRoot,
    socket,
    epochFile,
    epoch,
    endpointSha256,
    boundary: { endpointSha256, readEpoch: () => ({ ...epoch }) },
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

type Fixture = ReturnType<typeof fixture>;

/** Frontière dont chaque lecture successive rend l'epoch suivant de la liste. */
function scriptedBoundary(fx: Fixture, sequence: Array<Partial<SandboxDockerDaemonEpoch>>) {
  let index = 0;
  return {
    endpointSha256: fx.endpointSha256,
    readEpoch: () => {
      const patch = sequence[Math.min(index, sequence.length - 1)] ?? {};
      index += 1;
      return { ...fx.epoch, ...patch };
    },
    reads: () => index,
  };
}

function emptyDocker(args: string[]): { status: number; stdout: string; stderr: string } {
  return args[0] === "info"
    ? { status: 0, stdout: `"${ENGINE_ID}"\n`, stderr: "" }
    : { status: 0, stdout: "", stderr: "" };
}

function ownerId(fx: Fixture): string {
  const path = join(fx.journalRoot, "owner-id");
  if (!existsSync(path)) writeFileSync(path, `${randomBytes(16).toString("hex")}\n`, { mode: 0o600 });
  return readFileSync(path, "utf8").trim();
}

/** Journal de run tel qu'un crash le laisse sur disque. */
function writeJournal(fx: Fixture, overrides: Record<string, unknown> = {}): string {
  const owner = ownerId(fx);
  const runId = randomBytes(16).toString("hex");
  writeFileSync(join(fx.journalRoot, `${runId}.json`), `${JSON.stringify({
    version: 2,
    run_id: runId,
    owner_id: owner,
    created_at: new Date().toISOString(),
    key_root: fx.keyRoot,
    result_root: fx.resultRoot,
    daemon_id: ENGINE_ID,
    daemon_epoch: FENCED_INVOCATION,
    daemon_endpoint_sha256: fx.endpointSha256,
    ...overrides,
  })}\n`, { mode: 0o600 });
  return runId;
}

function reconcile(
  fx: Fixture,
  run: LifecycleDockerRunner = emptyDocker,
  daemon: { endpointSha256: string; readEpoch: () => SandboxDockerDaemonEpoch } = fx.boundary,
) {
  return reconcileSandboxLifecycleResidues({
    daemon,
    run,
    journalRoot: fx.journalRoot,
    keyRoot: fx.keyRoot,
    resultRoot: fx.resultRoot,
    sleep: () => {},
  });
}

test("un owner-id de contenu invalide ferme le runtime au lieu d'être régénéré", () => {
  const fx = fixture();
  try {
    const ownerPath = join(fx.journalRoot, "owner-id");
    writeFileSync(ownerPath, "pas-un-owner-id\n", { mode: 0o600 });
    const result = reconcile(fx);
    assert.equal(result.clean, false);
    assert.match(String(result.reason), /owner-id non fiable/);
    assert.equal(getSandboxLifecycleState(), "degraded");
    // La valeur suspecte n'est jamais écrasée : elle reste inspectable.
    assert.equal(readFileSync(ownerPath, "utf8").trim(), "pas-un-owner-id");
  } finally {
    fx.cleanup();
  }
});

test("une racine journal détenue par un autre uid ferme le runtime", () => {
  const fx = fixture();
  // Impossible à créer sans privilèges : on simule l'UID courant, pas le
  // résultat du contrôle. Le stat de la racine reste celui du vrai disque.
  const realGetuid = process.getuid;
  try {
    const foreign = (realGetuid ? realGetuid.call(process) : 0) + 1;
    process.getuid = () => foreign;
    const result = reconcile(fx);
    assert.equal(result.clean, false);
    assert.match(String(result.reason), /racine journal non privée/);
    assert.equal(getSandboxLifecycleState(), "degraded");
  } finally {
    process.getuid = realGetuid;
    fx.cleanup();
  }
});

test("un runtime.lock non régulier interdit l'initialisation", async () => {
  const fx = fixture();
  try {
    const lockPath = join(fx.journalRoot, "runtime.lock");
    const made = spawnSync("mkfifo", [lockPath], { encoding: "utf8" });
    assert.equal(made.status, 0, `mkfifo indisponible: ${made.stderr ?? made.error?.message}`);
    assert.equal(lstatSync(lockPath).isFIFO(), true);

    await assert.rejects(
      () => initializeSandboxLifecycleRuntime({
        daemon: fx.boundary,
        run: emptyDocker,
        journalRoot: fx.journalRoot,
        keyRoot: fx.keyRoot,
        resultRoot: fx.resultRoot,
        sleep: () => {},
      }),
      /fichier lock non fiable/,
    );
    // Le squat n'est ni supprimé ni remplacé par un fichier régulier.
    assert.equal(lstatSync(lockPath).isFIFO(), true);
  } finally {
    fx.cleanup();
  }
});

test("la frontière daemon lue depuis process.env exige un socket dédié", () => {
  const fx = fixture();
  const saved = { ...process.env };
  try {
    process.env.BOBY_DOCKER_REQUIRE_DEDICATED = "1";
    process.env.DOCKER_HOST = `unix://${fx.socket}`;
    process.env.BOBY_DOCKER_SOCKET_PATH = fx.socket;
    process.env.BOBY_DOCKER_EPOCH_FILE = fx.epochFile;
    process.env.BOBY_DOCKER_DATA_ROOT = fx.dataRoot;

    const boundary = sandboxDockerDaemonBoundaryFromEnv();
    assert.equal(
      boundary.endpointSha256,
      createHash("sha256").update(`unix://${fx.socket}`).digest("hex"),
    );
    assert.deepEqual(boundary.readEpoch(), fx.epoch);

    // Un environnement explicite est accepté à l'identique : la frontière ne
    // dépend d'aucune variable implicite au-delà de celle qu'on lui passe.
    const injected = sandboxDockerDaemonBoundaryFromEnv({
      BOBY_DOCKER_REQUIRE_DEDICATED: "1",
      DOCKER_HOST: `unix://${fx.socket}`,
      BOBY_DOCKER_SOCKET_PATH: fx.socket,
      BOBY_DOCKER_EPOCH_FILE: fx.epochFile,
      BOBY_DOCKER_DATA_ROOT: fx.dataRoot,
    });
    assert.equal(injected.endpointSha256, boundary.endpointSha256);

    // Exigence posée mais aucune coordonnée fournie : rien n'est deviné.
    assert.throws(
      () => sandboxDockerDaemonBoundaryFromEnv({ BOBY_DOCKER_REQUIRE_DEDICATED: "1" }),
      /frontière daemon dédié incomplète/,
    );

    // Plateforme sans notion d'UID : le socket per-user ne peut pas être
    // reconnu, seule la marque /boby-docker/ autorise encore la frontière.
    const realGetuid = process.getuid;
    try {
      process.getuid = undefined;
      assert.throws(
        () => sandboxDockerDaemonBoundaryFromEnv({
          BOBY_DOCKER_REQUIRE_DEDICATED: "1",
          DOCKER_HOST: "unix:///run/user/1000/docker.sock",
          BOBY_DOCKER_SOCKET_PATH: "/run/user/1000/docker.sock",
          BOBY_DOCKER_EPOCH_FILE: fx.epochFile,
          BOBY_DOCKER_DATA_ROOT: fx.dataRoot,
        }),
        /socket Docker partagé interdit/,
      );
    } finally {
      process.getuid = realGetuid;
    }

    // Un data-root différent de celui publié par l'epoch n'est pas le daemon
    // dédié attendu, même si le socket et le hash concordent.
    process.env.BOBY_DOCKER_DATA_ROOT = join(fx.root, "autre-data");
    assert.throws(() => sandboxDockerDaemonBoundaryFromEnv().readEpoch(), /data-root daemon inattendu/);

    // Les sockets partagés du système restent interdits via process.env.
    process.env.BOBY_DOCKER_DATA_ROOT = fx.dataRoot;
    process.env.DOCKER_HOST = "unix:///var/run/docker.sock";
    process.env.BOBY_DOCKER_SOCKET_PATH = "/var/run/docker.sock";
    assert.throws(() => sandboxDockerDaemonBoundaryFromEnv(), /socket Docker partagé interdit/);

    // Sans exigence explicite de daemon dédié, aucune frontière n'est produite.
    process.env.BOBY_DOCKER_REQUIRE_DEDICATED = "0";
    assert.throws(() => sandboxDockerDaemonBoundaryFromEnv(), /daemon Docker dédié non exigé/);
  } finally {
    for (const key of Object.keys(process.env)) {
      if (!(key in saved)) delete process.env[key];
    }
    Object.assign(process.env, saved);
    fx.cleanup();
  }
});

test("le runner Docker par défaut ne prouve aucun daemon sans client installé", () => {
  const fx = fixture();
  const savedPath = process.env.PATH;
  const savedHome = process.env.HOME;
  const savedHost = process.env.DOCKER_HOST;
  try {
    // 1. Binaire explicite, environnement complet : le spawn a lieu, sa sortie
    //    est lue, et une identité non-JSON ferme le runtime.
    process.env.DOCKER_HOST = `unix://${fx.socket}`;
    const echoed = probeSandboxLifecycleResidues({
      daemon: fx.boundary,
      dockerBin: "/bin/echo",
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
    });
    assert.equal(echoed.clean, false);
    assert.match(String(echoed.reason), /identité daemon non JSON/);

    // 2. Binaire par défaut ("docker") sans PATH ni HOME héritables : le
    //    runner retombe sur son environnement minimal et n'invente rien.
    delete process.env.PATH;
    delete process.env.HOME;
    const byDefault = probeSandboxLifecycleResidues({
      daemon: fx.boundary,
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
    });
    assert.equal(byDefault.clean, false);
    assert.match(String(byDefault.reason), /identité daemon/);

    // 3. Sans DOCKER_HOST et avec un binaire absent : erreur de spawn, aucune
    //    sortie — le transport est déclaré inconnu, jamais « propre ».
    delete process.env.DOCKER_HOST;
    const absent = probeSandboxLifecycleResidues({
      daemon: fx.boundary,
      dockerBin: join(fx.root, "docker-absent"),
      keyRoot: fx.keyRoot,
      resultRoot: fx.resultRoot,
    });
    assert.equal(absent.clean, false);
    assert.match(String(absent.reason), /sans preuve causale \(docker-client-spawn-error\)/);
  } finally {
    if (savedPath === undefined) delete process.env.PATH; else process.env.PATH = savedPath;
    if (savedHome === undefined) delete process.env.HOME; else process.env.HOME = savedHome;
    if (savedHost === undefined) delete process.env.DOCKER_HOST; else process.env.DOCKER_HOST = savedHost;
    fx.cleanup();
  }
});

test("un `docker info` en échec applicatif ferme la réconciliation", () => {
  const fx = fixture();
  try {
    const result = reconcile(fx, () => ({ status: 1, stdout: "", stderr: "daemon injoignable" }));
    assert.equal(result.clean, false);
    assert.match(String(result.reason), /identité daemon a échoué \(daemon injoignable\)/);
    assert.equal(getSandboxLifecycleState(), "degraded");
    resetSandboxLifecycleForTests();

    // Échec entièrement muet : le statut brut sert de cause, jamais un
    // message inventé ni un succès par défaut.
    const silent = reconcile(fx, () => ({ status: 3, stdout: "", stderr: "" }));
    assert.equal(silent.clean, false);
    assert.match(String(silent.reason), /identité daemon a échoué \(3\)/);
  } finally {
    fx.cleanup();
  }
});

test("la garde d'epoch entoure chaque commande Docker de deux lectures", () => {
  const fx = fixture();
  try {
    // 1. L'epoch a déjà changé AVANT la commande : rien n'est lancé.
    const before = scriptedBoundary(fx, [{}, { invocation_id: OTHER_INVOCATION }]);
    let launched = 0;
    const changedBefore = reconcile(fx, (args) => { launched += 1; return emptyDocker(args); }, before);
    assert.equal(changedBefore.clean, false);
    assert.match(String(changedBefore.reason), /sans preuve causale \(docker-daemon-epoch-changed\)/);
    assert.equal(launched, 0, "aucune commande Docker lancée sur un epoch périmé");
    resetSandboxLifecycleForTests();

    // 2. Le client lui-même jette : l'échec est traité comme un transport
    //    inconnu, jamais comme un simple statut non-zéro.
    const throwing = reconcile(fx, () => { throw new Error("client docker absent"); });
    assert.equal(throwing.clean, false);
    assert.match(String(throwing.reason), /sans preuve causale \(docker-client-spawn-error\)/);
    resetSandboxLifecycleForTests();

    // 3. L'epoch change APRÈS la commande : la sortie observée ne prouve plus
    //    rien, même si le client a rendu status=0.
    const after = scriptedBoundary(fx, [{}, {}, { invocation_id: OTHER_INVOCATION }]);
    const changedAfter = reconcile(fx, emptyDocker, after);
    assert.equal(changedAfter.clean, false);
    assert.match(String(changedAfter.reason), /sans preuve causale \(docker-daemon-epoch-changed\)/);
    assert.ok(after.reads() >= 3, "l'epoch est relu avant ET après la commande");
  } finally {
    fx.cleanup();
  }
});

test("un `docker inspect` sans identité prouvable interdit toute suppression", () => {
  const runId = "a".repeat(32);
  const owner = "b".repeat(32);
  const containerId = "c".repeat(12);
  const removals: string[][] = [];
  const cleanup = (inspect: unknown) => {
    removals.length = 0;
    strictCleanupSandboxRun(runId, owner, (args) => {
      if (args[0] === "ps") return { status: 0, stdout: `${containerId}\n`, stderr: "" };
      if (args[0] === "inspect") return { status: 0, stdout: JSON.stringify(inspect), stderr: "" };
      if (args[0] === "rm") { removals.push(args); return { status: 0, stdout: "", stderr: "" }; }
      return { status: 0, stdout: "", stderr: "" };
    }, () => {});
  };

  // 1. `inspect` ne rend pas de tableau : aucune ressource n'est décrite.
  assert.throws(() => cleanup({ Name: "/boby-sbox-x" }), /inspect Docker vide/);
  assert.deepEqual(removals, [], "aucune suppression sans description");

  // 2. Description sans nom : le nom attendu ne peut pas être confronté.
  assert.throws(
    () => cleanup([{ Config: { Labels: { "boby.sandbox.managed": "1" } } }]),
    /identité container non prouvée/,
  );
  assert.deepEqual(removals, []);

  // 3. Bon nom mais aucun label : l'appartenance n'est pas prouvée.
  assert.throws(
    () => cleanup([{ Name: `/boby-sbox-${runId}` }]),
    /identité container non prouvée/,
  );
  assert.deepEqual(removals, []);
});

test("un nettoyage Docker jamais confirmé remonte la dernière cause après deux essais", () => {
  const runId = "d".repeat(32);
  const owner = "e".repeat(32);
  const containerId = "f".repeat(12);
  let attempts = 0;
  assert.throws(
    () => strictCleanupSandboxRun(runId, owner, (args) => {
      if (args[0] === "ps") { attempts += 1; return { status: 0, stdout: `${containerId}\n`, stderr: "" }; }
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
                "boby.sandbox.owner": owner,
                "boby.sandbox.kind": "cage",
              },
            },
          }]),
        };
      }
      return { status: 0, stdout: "", stderr: "" };
    }, () => {}),
    /ressources Docker encore présentes/,
  );
  assert.ok(attempts >= 4, "les deux tentatives complètes ont bien eu lieu");
});

test("un journal dont le JSON n'est pas un objet est refusé", () => {
  const fx = fixture();
  try {
    ownerId(fx);
    const runId = randomBytes(16).toString("hex");
    writeFileSync(join(fx.journalRoot, `${runId}.json`), "42\n", { mode: 0o600 });
    const result = reconcile(fx);
    assert.equal(result.clean, false);
    assert.match(String(result.reason), /identité journal invalide/);
    // Le journal suspect n'est pas supprimé : il reste la preuve du crash.
    assert.equal(existsSync(join(fx.journalRoot, `${runId}.json`)), true);
  } finally {
    fx.cleanup();
  }
});

test("un répertoire-clé résiduel non fiable n'est jamais supprimé", () => {
  const fx = fixture();
  try {
    // Référence : un résidu conforme (répertoire réel sous la racine déclarée)
    // est bien reconnu comme fiable et supprimé.
    const sane = writeJournal(fx);
    const saneKey = join(fx.keyRoot, `sgw-${sane}`);
    mkdirSync(saneKey, { recursive: true, mode: 0o700 });
    writeFileSync(join(saneKey, "key"), "clé résiduelle\n", { mode: 0o600 });
    const saneActive = join(fx.resultRoot, "active");
    mkdirSync(saneActive, { recursive: true, mode: 0o700 });
    writeFileSync(join(saneActive, ".boby-run-id"), `${sane}\n`, { mode: 0o600 });
    const cleaned = reconcile(fx);
    assert.equal(cleaned.clean, true, cleaned.reason);
    assert.equal(existsSync(saneKey), false);
    assert.equal(existsSync(saneActive), false);
    resetSandboxLifecycleForTests();

    const runId = writeJournal(fx);
    const keyPath = join(fx.keyRoot, `sgw-${runId}`);
    writeFileSync(keyPath, "ceci n'est pas un répertoire\n", { mode: 0o600 });
    const result = reconcile(fx);
    assert.equal(result.clean, false);
    assert.match(String(result.reason), /répertoire-clé non fiable/);
    assert.equal(existsSync(keyPath), true, "le résidu suspect reste intact");
  } finally {
    fx.cleanup();
  }
});

test("un courier actif détourné hors de la racine résultats n'est jamais supprimé", () => {
  const fx = fixture();
  try {
    const runId = writeJournal(fx);
    const elsewhere = join(fx.root, "ailleurs");
    mkdirSync(elsewhere, { recursive: true, mode: 0o700 });
    writeFileSync(join(elsewhere, ".boby-run-id"), `${runId}\n`, { mode: 0o600 });
    symlinkSync(elsewhere, join(fx.resultRoot, "active"));

    const result = reconcile(fx);
    assert.equal(result.clean, false);
    assert.match(String(result.reason), /courier actif non fiable/);
    assert.equal(existsSync(join(elsewhere, ".boby-run-id")), true, "la cible du lien reste intacte");
  } finally {
    fx.cleanup();
  }
});

test("un run jamais lié au daemon ne tolère aucun courier actif à son nom", () => {
  const fx = fixture();
  try {
    const unbound = { daemon_id: null, daemon_epoch: null };
    const activeDir = join(fx.resultRoot, "active");
    mkdirSync(activeDir, { recursive: true, mode: 0o700 });

    // 1. Le marker n'est pas un fichier régulier : il n'est même pas lu.
    const first = writeJournal(fx, unbound);
    mkdirSync(join(activeDir, ".boby-run-id"), { mode: 0o700 });
    const opaque = reconcile(fx);
    assert.equal(opaque.clean, false);
    assert.match(String(opaque.reason), /marker active non fiable/);
    assert.equal(existsSync(join(fx.journalRoot, `${first}.json`)), true);
    rmSync(join(activeDir, ".boby-run-id"), { recursive: true, force: true });
    resetSandboxLifecycleForTests();

    // 2. Marker régulier au nom du run : un run non lié ne peut pas avoir
    //    produit ce courier — l'ambiguïté ferme le runtime.
    writeFileSync(join(activeDir, ".boby-run-id"), `${first}\n`, { mode: 0o600 });
    const owned = reconcile(fx);
    assert.equal(owned.clean, false);
    assert.match(String(owned.reason), /résidu impossible avant liaison daemon/);
    assert.equal(existsSync(join(fx.journalRoot, `${first}.json`)), true);
    resetSandboxLifecycleForTests();

    // 3. Marker appartenant à un AUTRE run : le journal non lié est réconcilié.
    writeFileSync(join(activeDir, ".boby-run-id"), `${"9".repeat(32)}\n`, { mode: 0o600 });
    const foreign = reconcile(fx);
    assert.equal(foreign.clean, false, "le courier étranger reste un résidu global");
    assert.match(String(foreign.reason), /courier active résiduel détecté/);
    assert.equal(existsSync(join(fx.journalRoot, `${first}.json`)), false, "le journal non lié est purgé");
  } finally {
    fx.cleanup();
  }
});

test("le probe refuse un moteur, un transport ou un statut Docker non concluants", () => {
  const fx = fixture();
  const probe = (run: LifecycleDockerRunner) => probeSandboxLifecycleResidues({
    daemon: fx.boundary,
    run,
    journalRoot: fx.journalRoot,
    keyRoot: fx.keyRoot,
    resultRoot: fx.resultRoot,
  });
  try {
    // 1. Le moteur répondant n'est pas celui publié par l'epoch.
    const wrongEngine = probe((args) => (args[0] === "info"
      ? { status: 0, stdout: `"autre-moteur-docker"\n`, stderr: "" }
      : { status: 0, stdout: "", stderr: "" }));
    assert.equal(wrongEngine.clean, false);
    assert.match(String(wrongEngine.reason), /engine courant différent de l'epoch publié/);
    resetSandboxLifecycleForTests();

    // 2. L'énumération elle-même n'a pas de statut : transport inconnu.
    const unknown = probe((args) => (args[0] === "info"
      ? { status: 0, stdout: `"${ENGINE_ID}"\n`, stderr: "" }
      : { status: null, stdout: "", stderr: "" }));
    assert.equal(unknown.clean, false);
    assert.match(String(unknown.reason), /transport Docker inconnu \(docker-command-unknown\)/);
    resetSandboxLifecycleForTests();

    // 3. Statut non-zéro sur une énumération : refus explicite, pas de « clean ».
    const refused = probe((args) => (args[0] === "info"
      ? { status: 0, stdout: `"${ENGINE_ID}"\n`, stderr: "" }
      : { status: 1, stdout: "", stderr: "permission denied" }));
    assert.equal(refused.clean, false);
    assert.match(String(refused.reason), /permission denied/);
    assert.equal(getSandboxLifecycleState(), "degraded");
    resetSandboxLifecycleForTests();

    // 4. Refus muet : le statut brut est rapporté, jamais masqué.
    const mute = probe((args) => (args[0] === "info"
      ? { status: 0, stdout: `"${ENGINE_ID}"\n`, stderr: "" }
      : { status: 2, stdout: "", stderr: "" }));
    assert.equal(mute.clean, false);
    assert.match(String(mute.reason), /Docker status 2/);
  } finally {
    fx.cleanup();
  }
});
