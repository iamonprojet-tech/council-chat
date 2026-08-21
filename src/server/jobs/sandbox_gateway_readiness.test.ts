// Readiness et GC du sidecar gateway : les boucles d'attente ne sont jamais
// mises en échec par `sandbox_gateway.test.ts` (le mock répond vert au premier
// essai), et le GC best-effort n'a aucun test.
//
// Aucun Docker réel : le runner est injecté, comme dans la suite existante.
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  gcAllGatewayOrphans,
  gcGatewayByLabel,
  makeWriteKey,
  SandboxGatewayError,
  setupSandboxGateway,
  type CmdResult,
  type CmdRunner,
} from "./sandbox_gateway.ts";

interface Scenario {
  /** Nombre d'échecs de la sonde process avant de rendre `true`. */
  notRunning?: number;
  /** Nombre d'échecs de la sonde TCP avant de rendre `status: 0`. */
  notListening?: number;
  failOn?: string;
}

function runner(scenario: Scenario = {}): {
  run: CmdRunner;
  calls: string[][];
  sleeps: number[];
} {
  const calls: string[][] = [];
  const sleeps: number[] = [];
  let processProbes = 0;
  let tcpProbes = 0;
  // Docker simulé avec un état réel : ce qui a été supprimé ne réapparaît pas.
  let containers = ["cid-1", "cid-2"];
  let networks = ["net-1"];
  const run: CmdRunner = (_bin, args) => {
    calls.push(args);
    const joined = args.join(" ");
    if (scenario.failOn && joined.includes(scenario.failOn)) {
      return { status: 1, stdout: "", stderr: "boom" };
    }
    if (args[0] === "inspect" && joined.includes("State.Running")) {
      processProbes += 1;
      const running = processProbes > (scenario.notRunning ?? 0);
      return { status: 0, stdout: running ? "true\n" : "false\n", stderr: "" };
    }
    if (args[0] === "exec") {
      tcpProbes += 1;
      return tcpProbes > (scenario.notListening ?? 0)
        ? { status: 0, stdout: "", stderr: "" }
        : { status: 1, stdout: "", stderr: "" };
    }
    if (args[0] === "logs") return { status: 0, stdout: "", stderr: "sidecar: clé illisible" };
    if (args[0] === "ps") return { status: 0, stdout: `${containers.join(" ")}\n`, stderr: "" };
    if (args[0] === "rm") {
      containers = [];
      return { status: 0, stdout: "", stderr: "" };
    }
    if (args[0] === "network" && args[1] === "ls") {
      return { status: 0, stdout: `${networks.join(" ")}\n`, stderr: "" };
    }
    if (args[0] === "network" && args[1] === "rm") {
      networks = [];
      return { status: 0, stdout: "", stderr: "" };
    }
    return { status: 0, stdout: "", stderr: "" } as CmdResult;
  };
  return { run, calls, sleeps };
}

function deps(scenario: Scenario, sleeps: number[], run: CmdRunner, onCleanup?: () => void) {
  return {
    run,
    sleep: (ms: number) => {
      sleeps.push(ms);
    },
    writeKey: () => ({ path: "/run/k/key", cleanup: () => onCleanup?.() }),
  };
}

test("image gateway absente : rien n'est créé et la clé n'est jamais écrite", () => {
  const { run, calls, sleeps } = runner({ failOn: "image inspect" });
  let keyWritten = false;
  assert.throws(
    () => setupSandboxGateway({
      apiKey: "sk-sentinel", runId: "job-image",
      deps: {
        run,
        sleep: (ms: number) => sleeps.push(ms),
        writeKey: () => {
          keyWritten = true;
          return { path: "/run/k/key", cleanup: () => {} };
        },
      },
    }),
    /image .* absente/,
  );
  assert.equal(keyWritten, false, "la clé ne doit pas être écrite si l'image manque");
  assert.equal(calls.filter((c) => c[0] === "network" && c[1] === "create").length, 0);
});

test("sidecar qui ne démarre jamais : refus après épuisement des tentatives, clé nettoyée", () => {
  const sleeps: number[] = [];
  const { run, calls } = runner({ notRunning: 99 });
  let keyCleaned = false;
  assert.throws(
    () => setupSandboxGateway({
      apiKey: "sk-sentinel", runId: "job-down",
      deps: deps({}, sleeps, run, () => { keyCleaned = true; }),
    }),
    /sidecar non démarré : sidecar: clé illisible/,
  );
  // 15 sondes process, 15 attentes, puis lecture des logs pour la cause.
  assert.equal(calls.filter((c) => c[0] === "inspect").length, 15);
  assert.equal(sleeps.length, 15);
  assert.ok(calls.some((c) => c[0] === "logs"));
  // Aucune sonde TCP n'est tentée sur un process mort.
  assert.equal(calls.filter((c) => c[0] === "exec").length, 0);
  assert.equal(keyCleaned, true);
});

test("sidecar vivant mais port fermé : refus explicite sur le port du gateway", () => {
  const sleeps: number[] = [];
  const { run, calls } = runner({ notListening: 99 });
  let keyCleaned = false;
  assert.throws(
    () => setupSandboxGateway({
      apiKey: "sk-sentinel", runId: "job-mute",
      deps: deps({}, sleeps, run, () => { keyCleaned = true; }),
    }),
    /sidecar n'écoute pas sur 8791/,
  );
  assert.equal(calls.filter((c) => c[0] === "exec").length, 15);
  assert.equal(keyCleaned, true);
});

test("readiness lente : le handle est rendu après plusieurs tentatives, sans échec", () => {
  const sleeps: number[] = [];
  const { run, calls } = runner({ notRunning: 3, notListening: 2 });
  const handle = setupSandboxGateway({
    apiKey: "sk-sentinel", runId: "job-slow", runToken: "rt-slow",
    deps: deps({}, sleeps, run),
  });
  assert.equal(calls.filter((c) => c[0] === "inspect").length, 4);
  assert.equal(calls.filter((c) => c[0] === "exec").length, 3);
  // 3 attentes process + 2 attentes TCP : la boucle n'attend pas après succès.
  assert.equal(sleeps.length, 5);
  assert.match(handle.baseUrl, /:8791$/);
  handle.teardown();
});

test("setupSandboxGateway refuse une étiquette de run ou de propriétaire non conforme", () => {
  const sleeps: number[] = [];
  const { run } = runner();
  assert.throws(
    () => setupSandboxGateway({
      apiKey: "sk-sentinel", runId: "job-label", runLabel: "boby.sandbox.run=avec espace",
      deps: deps({}, sleeps, run),
    }),
    /runLabel invalide/,
  );
  assert.throws(
    () => setupSandboxGateway({
      apiKey: "sk-sentinel", runId: "job-owner", ownerId: "pas-un-hex",
      deps: deps({}, sleeps, run),
    }),
    /ownerId invalide/,
  );
});

test("les étiquettes run/propriétaire valides sont propagées à toutes les ressources", () => {
  const sleeps: number[] = [];
  const { run, calls } = runner();
  const ownerId = "0".repeat(32);
  const handle = setupSandboxGateway({
    apiKey: "sk-sentinel", runId: "job-labels", ownerId,
    runLabel: "boby.sandbox.run=job-labels",
    deps: deps({}, sleeps, run),
  });
  const sidecar = calls.find((c) => c[0] === "run");
  assert.ok(sidecar);
  assert.ok(sidecar.includes(`boby.sandbox.owner=${ownerId}`));
  assert.ok(sidecar.includes("boby.sandbox.run=job-labels"));
  for (const create of calls.filter((c) => c[0] === "network" && c[1] === "create")) {
    assert.ok(create.includes(`boby.sandbox.owner=${ownerId}`));
    assert.ok(create.includes("boby.sandbox.run=job-labels"));
  }
  handle.teardown();
});

test("GC best-effort : conteneurs et réseaux étiquetés sont supprimés, puis l'appel est idempotent", () => {
  const { run, calls } = runner();
  gcGatewayByLabel("boby.sandbox.gw=1", run);
  const removed = calls.find((c) => c[0] === "rm");
  assert.deepEqual(removed, ["rm", "-f", "cid-1", "cid-2"]);
  const netRemoved = calls.find((c) => c[0] === "network" && c[1] === "rm");
  assert.deepEqual(netRemoved, ["network", "rm", "net-1"]);

  // Rien à supprimer : aucune commande de mutation n'est émise.
  const empty: string[][] = [];
  const emptyRun: CmdRunner = (_bin, args) => {
    empty.push(args);
    return { status: 0, stdout: "", stderr: "" };
  };
  gcAllGatewayOrphans(emptyRun);
  assert.equal(empty.filter((c) => c[0] === "rm").length, 0);
  assert.equal(empty.filter((c) => c[0] === "network" && c[1] === "rm").length, 0);
  assert.equal(empty.length, 2, "seulement les deux listages");
});

test("makeWriteKey refuse une racine aliasée et un identifiant de run non canonique", () => {
  const root = mkdtempSync(join(tmpdir(), "boby-gw-key-root-"));
  try {
    const real = join(root, "real");
    mkdirSync(real, { mode: 0o700 });
    const alias = join(root, "alias");
    symlinkSync(real, alias);

    // La racine elle-même est un symlink : refus avant toute écriture.
    assert.throws(() => makeWriteKey(alias)("sk-sentinel"), /racine fichier-clé non canonique/);

    // La racine est un vrai dossier, mais atteinte via un parent aliasé.
    assert.throws(
      () => makeWriteKey(join(alias, "sous"))("sk-sentinel"),
      /racine fichier-clé contient un alias ou symlink/,
    );

    // Identifiant de run hors forme canonique : refusé avant mkdir.
    assert.throws(
      () => makeWriteKey(real, "pas-un-run-id")("sk-sentinel"),
      /runId fichier-clé invalide/,
    );

    // Identifiant canonique : le dossier porte exactement ce run.
    const runId = "a".repeat(32);
    const key = makeWriteKey(real, runId)("sk-sentinel");
    assert.equal(key.path, join(real, `sgw-${runId}`, "key"));
    assert.equal(existsSync(key.path), true);
    key.cleanup();
    assert.equal(existsSync(join(real, `sgw-${runId}`)), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("une erreur de teardown après un échec de setup est signalée sans être masquée", () => {
  const sleeps: number[] = [];
  const { run } = runner({ failOn: "network create" });
  assert.throws(
    () => setupSandboxGateway({
      apiKey: "sk-sentinel", runId: "job-teardown-ko",
      deps: {
        run,
        sleep: (ms: number) => sleeps.push(ms),
        writeKey: () => ({
          path: "/run/k/key",
          cleanup: () => {
            throw new SandboxGatewayError("clé non supprimable");
          },
        }),
      },
    }),
    /teardown incomplet : sandbox gateway: clé non supprimable/,
  );
});
