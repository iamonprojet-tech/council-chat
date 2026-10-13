// Frontières d'annulation de `runInSandbox`, et diagnostic du runtime.
//
// FRONTIÈRE : aucun daemon Docker n'est joignable. Le client est le binaire
// factice de `test_helpers/fake_docker_client.ts`, `DOCKER_HOST` désigne un
// socket dédié INEXISTANT sous la racine privée 0700 du test. Aucune socket
// partagée n'est ouverte ni mutée, aucun port n'est écouté.
//
// Ce que ces cas prouvent, et qu'aucun test « nominal » ne peut prouver :
// `runInSandbox` marshalle les options de l'appelant APRÈS avoir pris la lease
// et AVANT de parler au daemon. Ces fenêtres sont SYNCHRONES (aucun `await`
// entre la prise de lease et le lancement de la cage) : une annulation qui
// arrive par la boucle d'événements ne peut jamais y tomber. Le seul point de
// contrôle réel est donc l'objet d'options lui-même — un accesseur, primitive
// JS standard, matérialise une annulation exactement dans la fenêtre visée.
// Chaque cas vérifie que l'accesseur n'est lu QU'UNE fois (`reads === 1`), donc
// que l'annulation tombe bien dans la fenêtre nommée et nulle part ailleurs.
//
// Les trois gardes forment une échelle, et l'état de cycle de vie résultant les
// distingue de façon observable :
//   - avant toute ressource Docker    → runtime « degraded » (rien à prouver) ;
//   - après montage du gateway        → runtime « ready »    (gateway démonté,
//                                        nettoyage prouvé) ;
//   - pendant la construction d'argv  → runtime « tainted »  (la cage a été
//                                        lancée puis tuée : transport ambigu).
//
// Dernier cas : le fallback de diagnostic du runtime. `reconcileSandboxLifecycle
// Residues` normalise son échec par `(error as Error).message` — un cast NON
// vérifié. Une frontière `readEpoch` injectée qui jette une valeur non-`Error`
// (ici `AbortSignal.throwIfAborted()`, qui rejette sa `reason` telle quelle)
// produit donc un rapport `{ clean:false, reason:undefined }`. Sans le fallback,
// l'opérateur lirait « runtime indisponible (undefined) ».

import { strict as assert } from "node:assert";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";

import { runInSandbox, type SandboxRunOptions } from "./docker-sandbox.ts";
import {
  getSandboxLifecycleState,
  initializeSandboxLifecycleRuntime,
  releaseSandboxLifecycleRuntimeLock,
  resetSandboxLifecycleForTests,
  type SandboxDockerDaemonEpoch,
} from "./sandbox_lifecycle.ts";
import {
  createFakeDockerBoundary,
  type FakeDockerBoundary,
} from "./test_helpers/fake_docker_client.ts";
import { linuxOnly } from "../test_helpers/linux_only.ts";
const LINUX_FLOCK = linuxOnly("flock(1) util-linux — verrou runtime du lifecycle sandbox");

let hx: FakeDockerBoundary;
let worktree: string;
let keyDir: string;
const savedEnv = new Map<string, string | undefined>();

function setEnv(key: string, value: string): void {
  if (!savedEnv.has(key)) savedEnv.set(key, process.env[key]);
  process.env[key] = value;
}

before(() => {
  hx = createFakeDockerBoundary("boby-cancel-");
  worktree = join(hx.root, "repo");
  mkdirSync(worktree, { mode: 0o755 });
  writeFileSync(join(worktree, "fichier.txt"), "contenu\n");
  const roots: Record<string, string> = {};
  for (const [key, name] of [
    ["BOBY_SANDBOX_RESULT_DIR", "sandbox-results"],
    ["BOBY_SANDBOX_GATEWAY_KEY_DIR", "sandbox-gw-tmp"],
    ["BOBY_SANDBOX_RUNTIME_DIR", "sandbox-runtime"],
  ] as const) {
    const path = join(hx.root, name);
    mkdirSync(path, { recursive: true, mode: 0o700 });
    chmodSync(path, 0o700);
    setEnv(key, path);
    roots[name] = path;
  }
  keyDir = roots["sandbox-gw-tmp"]!;
  setEnv("BOBY_DOCKER_REQUIRE_DEDICATED", "1");
  setEnv("DOCKER_HOST", hx.dockerHost);
  setEnv("BOBY_DOCKER_SOCKET_PATH", hx.socket);
  setEnv("BOBY_DOCKER_EPOCH_FILE", hx.epochFile);
  setEnv("BOBY_DOCKER_DATA_ROOT", hx.dataRoot);
});

after(async () => {
  await releaseSandboxLifecycleRuntimeLock();
  resetSandboxLifecycleForTests();
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  if (hx) rmSync(hx.root, { recursive: true, force: true });
});

beforeEach(() => {
  // Une taint est irréversible par construction : chaque cas repart d'un
  // runtime « ready », c'est justement ce que les cas d'échec prouvent.
  resetSandboxLifecycleForTests();
  hx.setMode("ok");
  rmSync(`${hx.cfg}.n`, { force: true });
  chmodSync(hx.dockerBin, 0o755);
});

/** Options de cage, en objet MUTABLE : les cas y greffent un accesseur. */
function cage(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    worktreePath: worktree,
    workspaceMode: "ro",
    command: "/bin/sh",
    args: ["-c", "echo ok"],
    dockerBin: hx.dockerBin,
    noSudo: true,
    ...overrides,
  };
}

/** Aucun fichier-clé de sidecar ne doit survivre à un run, quel qu'en soit le sort. */
function residualKeyFiles(): string[] {
  return readdirSync(keyDir).filter((name) => name.startsWith("sgw-"));
}

describe("runInSandbox — fenêtres d'annulation synchrones", () => {
  it("refuse avant toute ressource Docker quand l'annulation tombe pendant le marshalling des options", LINUX_FLOCK, async () => {
    // FENÊTRE 1 : entre `acquireSandboxLifecycleLease` et la première garde de
    // `runInSandboxLeased`, le seul code appelant qui tourne est la lecture des
    // propriétés énumérables de l'objet d'options (spread). Un accesseur y
    // annule le controller externe ; la lease propage l'annulation.
    const controller = new AbortController();
    const opts = cage({ signal: controller.signal });
    let reads = 0;
    Object.defineProperty(opts, "timeoutMs", {
      enumerable: true,
      configurable: true,
      get() {
        reads += 1;
        controller.abort(new Error("annulation utilisateur"));
        return 30_000;
      },
    });

    await assert.rejects(
      () => runInSandbox(opts as unknown as SandboxRunOptions),
      /^Error: runInSandbox: exécution annulée avant création de ressources Docker$/,
    );
    // L'annulation est tombée dans la fenêtre nommée, et une seule fois.
    assert.equal(reads, 1);
    // Refus AVANT toute commande Docker : rien n'a été créé, donc rien ne peut
    // être prouvé détruit — la lease est libérée sans markClean.
    assert.equal(getSandboxLifecycleState(), "degraded");
    // Aucun fichier-clé de sidecar n'a pu être écrit.
    assert.deepEqual(residualKeyFiles(), []);
  });

  it("refuse avant le lancement de la cage quand l'annulation tombe pendant le câblage du gateway", LINUX_FLOCK, async () => {
    // FENÊTRE 2 : le spread des options est SUPERFICIEL, donc l'objet imbriqué
    // `egressGateway` reste celui de l'appelant et n'est lu qu'APRÈS la garde
    // précédente. `maxRequests` est la dernière propriété lue avant le montage
    // du sidecar : le gateway est donc réellement monté, puis démonté.
    const controller = new AbortController();
    const egressGateway: Record<string, unknown> = { apiKey: "sk-ant-x", keyDir };
    let reads = 0;
    Object.defineProperty(egressGateway, "maxRequests", {
      enumerable: true,
      configurable: true,
      get() {
        reads += 1;
        controller.abort(new Error("annulation utilisateur"));
        return 7;
      },
    });

    await assert.rejects(
      () => runInSandbox(cage({
        signal: controller.signal,
        egressGateway,
      }) as unknown as SandboxRunOptions),
      /^Error: runInSandbox: exécution annulée avant lancement de la cage$/,
    );
    assert.equal(reads, 1);
    // Différence OBSERVABLE avec le cas précédent : ici des ressources ont
    // existé, et leur disparition est prouvée — nettoyage rejoué par le
    // `finally`, gateway démonté, lease markClean → le runtime reste ouvert.
    assert.equal(getSandboxLifecycleState(), "ready");
    // Le fichier-clé du sidecar a bien été écrit puis détruit par le teardown.
    assert.deepEqual(residualKeyFiles(), []);
  });

  it("tue la cage déjà lancée quand l'annulation tombe pendant la construction de l'argv Docker", LINUX_FLOCK, async () => {
    // FENÊTRE 3 : après la garde précédente, `buildDockerArgs` itère
    // `Object.entries(opts.env)`. En mode « ro » sans gateway, cet objet est
    // encore celui de l'appelant. L'annulation arrive donc AVANT que
    // l'exécuteur de la promesse ne pose son écouteur « abort » — et
    // `addEventListener("abort")` sur un signal DÉJÀ annulé ne se déclenche
    // jamais. Sans la branche synchrone, la cage tournerait jusqu'au timeout.
    hx.setMode("hang"); // la cage ne peut pas sortir seule : issue déterministe
    const controller = new AbortController();
    const env: Record<string, string> = { BOBY_JOB_ID: "job-42" };
    let reads = 0;
    Object.defineProperty(env, "BOBY_ANNULE", {
      enumerable: true,
      configurable: true,
      get() {
        reads += 1;
        controller.abort(new Error("annulation utilisateur"));
        return "1";
      },
    });

    await assert.rejects(
      () => runInSandbox(cage({
        signal: controller.signal,
        timeoutMs: 30_000,
        env,
      }) as unknown as SandboxRunOptions),
      // La cage a été tuée par signal : le transport devient ambigu, donc
      // aucun résultat ne franchit la frontière.
      /sans preuve causale/,
    );
    assert.equal(reads, 1);
    // La cage A ÉTÉ lancée puis tuée — c'est ce qui distingue cette fenêtre des
    // deux précédentes : le runtime se ferme définitivement.
    assert.equal(getSandboxLifecycleState(), "tainted");
    assert.deepEqual(residualKeyFiles(), []);
  });
});

describe("runInSandbox — diagnostic du runtime non réconcilié", () => {
  it("nomme la réconciliation non prouvée quand le rapport d'init n'a aucune raison", LINUX_FLOCK, async () => {
    // Ce cas repart d'un runtime NEUF : il mémorise volontairement un rapport
    // d'initialisation dégradé, ce qui doit rester local à ce test.
    await releaseSandboxLifecycleRuntimeLock();
    resetSandboxLifecycleForTests();

    const readEpochFile = (): SandboxDockerDaemonEpoch =>
      JSON.parse(readFileSync(hx.epochFile, "utf8")) as SandboxDockerDaemonEpoch;
    const stopper = new AbortController();
    let epochReads = 0;
    // INJECTION UNIQUE : la frontière epoch du daemon. C'est un lecteur
    // EXTERNE — le contrat TypeScript `readEpoch: () => Epoch` ne contraint pas
    // les valeurs qu'il jette. `throwIfAborted()` jette la `reason` TELLE
    // QUELLE, donc une chaîne nue : exactement ce que `(error as Error).message`
    // ne sait pas lire.
    const daemon = {
      endpointSha256: readEpochFile().endpoint_sha256,
      readEpoch: () => {
        epochReads += 1;
        stopper.signal.throwIfAborted();
        return readEpochFile();
      },
    };

    // Phase 1 : amorcer SANS `await`. Le prologue de l'initialisation est
    // SYNCHRONE ; la réconciliation, elle, est posée dans un microtask. La
    // fenêtre entre les deux est donc déterministe, sans aucun délai.
    const pending = initializeSandboxLifecycleRuntime({
      daemon,
      dockerBin: hx.dockerBin, // DOIT rester identique en phase 2
      journalRoot: process.env.BOBY_SANDBOX_RUNTIME_DIR!,
      keyRoot: process.env.BOBY_SANDBOX_GATEWAY_KEY_DIR!,
      resultRoot: process.env.BOBY_SANDBOX_RESULT_DIR!,
    });
    const readsBeforeAbort = epochReads;
    stopper.abort("lecteur epoch daemon arrêté"); // AVANT la réconciliation
    const boot = await pending;

    // Le prologue avait bien réussi (identité daemon prouvée) ; seule la
    // réconciliation a échoué, et son cast non vérifié a perdu le motif.
    assert.ok(readsBeforeAbort >= 1, `prologue non exécuté (${readsBeforeAbort})`);
    assert.ok(epochReads > readsBeforeAbort, "réconciliation non atteinte");
    assert.equal(boot.clean, false);
    assert.equal(boot.reason, undefined);

    // Phase 2 : le VRAI point d'entrée consomme ce rapport mémorisé.
    await assert.rejects(
      () => runInSandbox(cage() as unknown as SandboxRunOptions),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        // La conséquence utilisateur : un diagnostic lisible…
        assert.equal(
          error.message,
          "runInSandbox: runtime indisponible (réconciliation non prouvée)",
        );
        // …et surtout PAS « runtime indisponible (undefined) ».
        assert.equal(error.message.includes("undefined"), false);
        return true;
      },
    );
    // Aucune lease n'a pu être prise : le runtime reste fermé.
    assert.equal(getSandboxLifecycleState(), "degraded");

    // Ne pas laisser le rapport dégradé mémorisé fuiter hors de ce cas.
    await releaseSandboxLifecycleRuntimeLock();
    resetSandboxLifecycleForTests();
  });
});
