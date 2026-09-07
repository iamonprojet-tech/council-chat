// Refus et nettoyage sous bail : dépendances enregistrées, zéro Docker réel.
import assert from "node:assert/strict";
import * as childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, mock, test } from "node:test";

if (typeof mock.module !== "function") {
  test("les contrats lifecycle passent dans leur processus de dépendances simulées", () => {
    const child = childProcess.spawnSync(process.execPath, [
      "--experimental-test-module-mocks", "--test", "--test-force-exit", "--test-reporter=tap", import.meta.filename,
    ], {
      env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "test",
        NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE, NODE_NO_WARNINGS: process.env.NODE_NO_WARNINGS },
      encoding: "utf8", timeout: 15_000,
    });
    assert.equal(child.status, 0, child.stderr + child.stdout);
    assert.match(child.stdout, /# pass 17\b/);
    assert.match(child.stdout, /# fail 0\b/);
    assert.match(child.stdout, /# skipped 0\b/);
  });
} else {
const root = mkdtempSync(join(tmpdir(), "boby-workspace-lifecycle-contract-"));
process.env.BOBY_DB_PATH = join(root, "test.sqlite");
process.env.BOBY_DATA_ROOT = root;
process.env.NODE_ENV = "test";
process.env.BOBY_TEST_WORKSPACE_SANDBOX = "1";
process.env.DOCKER_HOST = `unix:///run/user/${process.getuid!()}/boby-build-test/${"a".repeat(32)}/docker.sock`;
process.env.BOBY_BUILD_DOCKER_HOST = process.env.DOCKER_HOST;
after(() => { mock.restoreAll(); rmSync(root, { recursive: true, force: true }); });

const guards = await import("./guards.ts");
const lifecycle = await import("../jobs/sandbox_lifecycle.ts");
const calls: string[] = [];
let executeBody = false;
let rejectKill = false;
let controller = new AbortController();
let acquireFailure: Error | null = null;
let commandFailure: Error | null = null;
let bindProbe: ((run: (args: string[]) => unknown) => void) | null = null;
let patchFailure: string | null = null;
let resetFailure = false;
let spawnProbe: ((args: string[]) => void) | null = null;
let cleanupProbe: (() => void) | null = null;
let cleanProbe: (() => void) | null = null;
let cleanupFailure: Error | null = null;
const commands: string[][] = [];
const inputChunks: string[] = [];
const syncOptions: childProcess.SpawnSyncOptions[] = [];
let syncResult: { status: number | null; signal: null; stdout?: string; stderr?: string; error?: Error } = {
  status: 0, signal: null, stdout: "", stderr: "",
};
const status = {
  realWorkspaceSandboxWired: false, optIn: true, dockerAvailable: true,
  dockerRootless: true, workspaceImageAvailable: true, dockerReason: "", lifecycleReady: true,
};
mock.module("node:child_process", { namedExports: {
  ...childProcess,
  spawn: (_command: string, args: string[]) => {
    assert.equal(executeBody, true, "aucun processus réel ne doit être lancé");
    calls.push("spawn");
    commands.push([...args]);
    spawnProbe?.(args);
    writeFileSync(args[args.indexOf("--cidfile") + 1], "d".repeat(64));
    const child = new EventEmitter();
    Object.assign(child, {
      stdout: new EventEmitter(), stderr: new EventEmitter(),
      stdin: { write: (text: string) => inputChunks.push(text), end: () => {} },
      kill: (signal: string) => {
        calls.push(`client:${signal}`);
        queueMicrotask(() => child.emit("close", null, signal));
      },
    });
    queueMicrotask(() => {
      if (patchFailure === null) { controller.abort(); return; }
      const gitArgs = args.slice(args.lastIndexOf("git") + 1);
      const operation = gitArgs.includes("--check") ? "check" : gitArgs.find((arg) =>
        ["status", "apply", "add", "commit", "reset", "clean"].includes(arg));
      child.emit("close", operation === patchFailure || (operation === "reset" && resetFailure) ? 1 : 0, null);
    });
    return child;
  },
  spawnSync: (_command: string, args: string[], options: childProcess.SpawnSyncOptions) => {
    calls.push(`raw:${args[0]}`);
    syncOptions.push(options);
    return syncResult;
  },
} });
mock.module("./guards.ts", { namedExports: {
  ...guards,
  getSandboxStatus: () => ({ ...status }),
} });
mock.module("../jobs/sandbox_lifecycle.ts", { namedExports: {
  ...lifecycle,
  acquireSandboxLifecycleLease: () => {
    if (acquireFailure) throw acquireFailure;
    return {
    runId: "b".repeat(32), ownerId: "c".repeat(32), runLabel: `boby.sandbox.run=${"b".repeat(32)}`,
    signal: controller.signal,
    bindDaemon: (run: (args: string[]) => unknown) => { calls.push("bind"); bindProbe?.(run); },
    // Le runner n'a pas exécuté le corps : le caller doit refuser son résultat.
    runDockerCommandAsync: async (_args: string[], run: () => Promise<unknown>) => {
      if (commandFailure) throw commandFailure;
      if (!executeBody) { calls.push("unobserved"); return { status: 0 }; }
      calls.push("guarded:run"); return run();
    },
    runDockerCommand: (args: string[], run: (args: string[]) => unknown) => {
      calls.push(`guarded:${args[0]}`);
      if (args[0] === "kill" && rejectKill) return { status: null, transportUnknown: true };
      return run(args);
    },
    markClean: () => { cleanProbe?.(); calls.push("clean"); },
    release: () => { calls.push("release"); },
  }; },
  strictCleanupSandboxRun: (_run: string, _owner: string, runner: (args: string[]) => unknown) => {
    calls.push("cleanup"); cleanupProbe?.();
    if (cleanupFailure) throw cleanupFailure;
    runner(["ps", "-aq"]);
  },
} });
const { runWorkspaceCommandInSandbox, workspaceSandboxUnreadyReason, applyPatchInSandbox, _internals } =
  await import("./workspace-sandbox.ts");
const { workspaceContentIdentity } = await import("./workspace_identity.ts");
const inputRepo = join(root, "verify-source");
const inputRoot = join(root, "sandbox-results", "active");
mkdirSync(inputRepo, { mode: 0o700 });
writeFileSync(join(inputRepo, "test.txt"), "entrée attestée\n");

test("une commande non observée est refusée et le nettoyage traverse encore le garde d'epoch", async () => {
  await assert.rejects(runWorkspaceCommandInSandbox({ repoPathCanonical: root, commandKey: "npm.test" }), /commande non observée/);
  assert.deepEqual(calls, ["bind", "unobserved", "cleanup", "guarded:ps", "raw:ps", "clean", "release"]);
});

test("l'annulation contrôle l'epoch avant de signaler le conteneur", async () => {
  calls.length = 0; executeBody = true; controller = new AbortController();
  const result = await runWorkspaceCommandInSandbox({ repoPathCanonical: root, commandKey: "npm.test" });
  assert.equal(result.ok, false);
  assert.equal(result.signal, "SIGTERM");
  assert.deepEqual(calls, ["bind", "guarded:run", "spawn", "guarded:kill", "raw:kill", "client:SIGTERM",
    "cleanup", "guarded:ps", "raw:ps", "clean", "release"]);
});

test("un epoch refusé empêche tout kill Docker mais libère toujours le client et le bail", async () => {
  calls.length = 0; rejectKill = true; controller = new AbortController();
  const result = await runWorkspaceCommandInSandbox({ repoPathCanonical: root, commandKey: "npm.test" });
  assert.equal(result.ok, false);
  assert.ok(calls.includes("guarded:kill"));
  assert.ok(!calls.includes("raw:kill"));
  assert.ok(calls.includes("client:SIGTERM"));
  assert.equal(calls.at(-1), "release");
});

function resetScenario() {
  calls.length = commands.length = inputChunks.length = syncOptions.length = 0;
  executeBody = true; rejectKill = false; controller = new AbortController();
  acquireFailure = commandFailure = null; bindProbe = null; patchFailure = null; resetFailure = false;
  spawnProbe = null; cleanupProbe = cleanProbe = null; cleanupFailure = null;
  syncResult = { status: 0, signal: null, stdout: "", stderr: "" };
  status.realWorkspaceSandboxWired = false; status.dockerAvailable = true; status.dockerReason = "";
}

test("un bail indisponible sans porte de test interdit tout lancement hors journal", async () => {
  resetScenario();
  acquireFailure = new Error("journal illisible");
  // Seul l'observateur est simulé : le verrou du module guards reste intact.
  status.realWorkspaceSandboxWired = true;
  delete process.env.BOBY_TEST_WORKSPACE_SANDBOX;
  try {
    await assert.rejects(runWorkspaceCommandInSandbox({ repoPathCanonical: root, commandKey: "npm.test" }),
      /journal lifecycle indisponible : journal illisible/);
    assert.deepEqual(calls, []);
  } finally { process.env.BOBY_TEST_WORKSPACE_SANDBOX = "1"; resetScenario(); }
});

test("une exception du garde de commande conserve sa cause après nettoyage et libération", async () => {
  resetScenario(); commandFailure = new Error("epoch changé avant lancement");
  await assert.rejects(runWorkspaceCommandInSandbox({ repoPathCanonical: root, commandKey: "npm.test" }),
    (error) => error === commandFailure);
  assert.deepEqual(calls, ["bind", "cleanup", "guarded:ps", "raw:ps", "clean", "release"]);
});

test("la liaison du daemon reçoit un environnement minimal et un timeout honnête", async () => {
  resetScenario();
  const saved = { PATH: process.env.PATH, HOME: process.env.HOME, DOCKER_HOST: process.env.DOCKER_HOST };
  // L'observation prête est simulée ; aucun socket n'est ouvert par les doubles.
  status.realWorkspaceSandboxWired = true;
  for (const name of Object.keys(saved)) delete process.env[name];
  syncResult = { status: null, signal: null, error: new Error("ETIMEDOUT") };
  bindProbe = (run) => {
    assert.deepEqual(run(["info"]), {
      status: null, signal: null, error: syncResult.error, timedOut: true, stdout: "", stderr: "",
    });
    assert.deepEqual(syncOptions[0].env, {
      PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", HOME: "/home/ubuntu",
      XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR ?? "",
    });
    throw new Error("identité du daemon non observée");
  };
  try {
    await assert.rejects(runWorkspaceCommandInSandbox({ repoPathCanonical: root, commandKey: "npm.test" }),
      /identité du daemon non observée/);
    assert.ok(!calls.includes("spawn"));
    assert.equal(calls.at(-1), "release");
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    resetScenario();
  }
});

test("l'indisponibilité Docker garde son diagnostic sans en inventer un", () => {
  resetScenario(); status.dockerAvailable = false;
  assert.equal(workspaceSandboxUnreadyReason(), "Docker indisponible");
  status.dockerReason = "socket absent";
  assert.equal(workspaceSandboxUnreadyReason(), "Docker indisponible : socket absent");
  assert.deepEqual(calls, []);
  resetScenario();
});

test("hors porte de test, le diagnostic distingue raccordement absent et lifecycle fermé", () => {
  resetScenario();
  const mode = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    assert.match(workspaceSandboxUnreadyReason()!, /exécution en cage non câblée/);
    status.realWorkspaceSandboxWired = true;
    status.lifecycleReady = false;
    assert.equal(workspaceSandboxUnreadyReason(), "runtime lifecycle non prêt ou identité daemon modifiée");
    assert.deepEqual(calls, []);
  } finally {
    process.env.NODE_ENV = mode;
    status.lifecycleReady = true;
    resetScenario();
  }
});

test("sans entrée attestée, la porte de test dédiée conserve l'annulation après refus du bail", async () => {
  resetScenario(); acquireFailure = new Error("journal absent");
  const result = await runWorkspaceCommandInSandbox({ repoPathCanonical: root, commandKey: "npm.test", signal: controller.signal });
  assert.equal(result.ok, false);
  assert.equal(result.signal, "SIGTERM");
  assert.deepEqual(calls, ["spawn", "raw:kill", "client:SIGTERM"]);
  assert.equal(existsSync(inputRoot), false);
});

test("le runner de test sans bail annule sa cage enregistrée et son client", async () => {
  resetScenario();
  const result = await _internals.runDocker(["run", "image-simulee"], 1_000, undefined, controller.signal);
  assert.equal(result.ok, false);
  assert.equal(result.signal, "SIGTERM");
  assert.deepEqual(calls, ["spawn", "raw:kill", "client:SIGTERM"]);
});

test("le reçu identifie la copie montée et son nettoyage précède markClean", async () => {
  resetScenario(); patchFailure = "success";
  const identity = workspaceContentIdentity(inputRepo);
  spawnProbe = (args) => {
    const mounted = args.filter((arg) => arg.startsWith("--mount=type=bind,source="));
    assert.deepEqual(mounted, [`--mount=type=bind,source=${inputRoot}/verify-input,target=/workspace`]);
    assert.equal(readFileSync(join(inputRoot, "verify-input", "test.txt"), "utf8"), "entrée attestée\n");
    writeFileSync(join(inputRoot, "verify-input", "generated.txt"), "sortie simulée\n");
  };
  cleanupProbe = () => assert.equal(existsSync(inputRoot), false);
  cleanProbe = () => assert.equal(existsSync(inputRoot), false);
  const result = await runWorkspaceCommandInSandbox({ repoPathCanonical: inputRepo, commandKey: "npm.test", verificationInput: true });
  assert.equal(result.ok, true);
  assert.equal(result.contentIdentity, identity);
  assert.equal(existsSync(join(inputRepo, "generated.txt")), false);
  assert.equal(workspaceContentIdentity(inputRepo), identity);
  assert.deepEqual(calls, ["bind", "guarded:run", "spawn", "cleanup", "guarded:ps", "raw:ps", "clean", "release"]);
});

test("une vérification sans bail refuse aussi la porte de test hors journal", async () => {
  resetScenario(); acquireFailure = new Error("journal absent");
  await assert.rejects(runWorkspaceCommandInSandbox({ repoPathCanonical: inputRepo, commandKey: "npm.test", verificationInput: true }), /journal absent/);
  assert.deepEqual(calls, []);
  assert.equal(existsSync(inputRoot), false);
});

test("une liaison daemon refusée précède toute préparation d'entrée", async () => {
  resetScenario();
  bindProbe = () => { throw new Error("epoch refusé"); };
  await assert.rejects(runWorkspaceCommandInSandbox({ repoPathCanonical: inputRepo, commandKey: "npm.test", verificationInput: true }), /epoch refusé/);
  assert.equal(existsSync(inputRoot), false);
  assert.equal(commands.length, 0);
  assert.equal(calls.at(-1), "release");
});

test("une cage dont le nettoyage échoue ne rend ni reçu ni copie réutilisable", async () => {
  resetScenario(); patchFailure = "success"; cleanupFailure = new Error("résidu Docker observé");
  await assert.rejects(runWorkspaceCommandInSandbox({ repoPathCanonical: inputRepo, commandKey: "npm.test", verificationInput: true }), /NON PROUVÉE.*résidu Docker/);
  assert.equal(existsSync(inputRoot), false);
  assert.equal(calls.includes("clean"), false);
  assert.equal(calls.at(-1), "release");
});

test("une copie refusée libère le bail sans lancer de commande", async () => {
  resetScenario();
  await assert.rejects(runWorkspaceCommandInSandbox({ repoPathCanonical: join(root, "absent"), commandKey: "npm.test", verificationInput: true }), /ENOENT/);
  assert.equal(commands.length, 0);
  assert.equal(existsSync(inputRoot), false);
  assert.deepEqual(calls, ["bind", "cleanup", "guarded:ps", "raw:ps", "clean", "release"]);
});

for (const failure of ["apply", "commit"]) {
  test(`un échec ${failure} déclenche un rollback sous bail et conserve son résultat réel`, async () => {
    resetScenario(); patchFailure = failure; resetFailure = failure === "commit";
    const result = await applyPatchInSandbox({
      repoPathCanonical: root, patchText: "patch simulé", author: "test", message: "test",
    });
    assert.equal(result.ok, false);
    assert.equal(result.commitSha, null);
    assert.equal(result.rollbackAttempted, true);
    assert.equal(result.rollbackOk, !resetFailure);
    assert.match(result.steps.at(-2)!.name, /^git.reset.hard \(rollback:/);
    assert.match(result.steps.at(-1)!.name, /^git.clean.fd \(rollback:/);
    assert.equal(result.steps.at(-2)!.result.ok, !resetFailure);
    assert.equal(result.steps.at(-1)!.result.ok, true);
    assert.deepEqual(inputChunks, ["patch simulé\n", "patch simulé\n"]);
    assert.equal(calls.filter((call) => call === "bind").length, commands.length);
    assert.equal(calls.filter((call) => call === "guarded:run").length, commands.length);
    assert.equal(calls.filter((call) => call === "release").length, commands.length);
    for (const args of commands) {
      assert.ok(args.includes(`boby.sandbox.run=${"b".repeat(32)}`));
      assert.ok(args.includes("--network=none"));
      assert.ok(args.includes("--cap-drop=ALL"));
    }
  });
}
}
