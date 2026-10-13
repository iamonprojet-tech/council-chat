// Tests de la topologie cage+gateway (P0 brique 4). Builders purs + setup mocké
// (aucun docker réel). L'e2e réel est deploy/sandbox/e2e-gateway-sandbox.sh.

import { strict as assert } from "node:assert";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  gatewayResourceNames,
  buildSidecarRunArgs,
  setupSandboxGateway,
  strictCleanupGatewayByLabel,
  makeWriteKey,
  SandboxGatewayError,
  type CmdRunner,
  type CmdResult,
} from "./sandbox_gateway.ts";

test("gatewayResourceNames : déterministe + anti-collision (runId distincts → noms distincts)", () => {
  const a = gatewayResourceNames("job-1");
  const b = gatewayResourceNames("job-1");
  assert.deepEqual(a, b); // déterministe
  const c = gatewayResourceNames("a/b");
  const d = gatewayResourceNames("ab"); // sanitize identique mais hash différent
  assert.notEqual(c.sidecar, d.sidecar);
  assert.match(a.netInternal, /-int$/);
  assert.match(a.netExternal, /-ext$/);
  assert.match(a.label, /^boby-sandbox-gw=/);
});

test("buildSidecarRunArgs : clé via FICHIER (pas -e), durci, token+quota", () => {
  const args = buildSidecarRunArgs({
    sidecar: "gw", netExternal: "ext", label: "boby-sandbox-gw=x",
    keyPath: "/run/sgw/key", maxRequests: 50, image: "boby/sandbox-auth-gateway:v1",
  });
  const s = args.join(" ");
  assert.match(s, /-v \/run\/sgw\/key:\/run\/key:ro/);
  assert.match(s, /ANTHROPIC_API_KEY_FILE=\/run\/key/);
  assert.ok(args.includes("BOBY_AUTH_GATEWAY_TOKEN"));
  assert.doesNotMatch(s, /BOBY_AUTH_GATEWAY_TOKEN=/);
  assert.match(s, /BOBY_AUTH_GATEWAY_MAX_REQUESTS=50/);
  assert.match(s, /BOBY_AUTH_GATEWAY_HOST=0\.0\.0\.0/);
  assert.match(s, /--user 0:0/);
  assert.match(s, /--cap-drop=ALL/);
  assert.match(s, /--read-only/);
  assert.match(s, /--security-opt=no-new-privileges/);
  // La VRAIE clé n'est jamais en -e (seulement le FICHIER).
  assert.doesNotMatch(s, /ANTHROPIC_API_KEY=[^_]/);
});

test("buildSidecarRunArgs : provider openai → fichier-clé OPENAI + upstream openai + schéma bearer", () => {
  const args = buildSidecarRunArgs({
    sidecar: "gw", netExternal: "ext", label: "boby-sandbox-gw=x",
    keyPath: "/run/sgw/key", maxRequests: 50, image: "boby/sandbox-auth-gateway:v1",
    provider: "openai",
  });
  const s = args.join(" ");
  assert.match(s, /OPENAI_API_KEY_FILE=\/run\/key/);
  assert.match(s, /BOBY_AUTH_GATEWAY_UPSTREAM_HOST=api\.openai\.com/);
  assert.match(s, /BOBY_AUTH_GATEWAY_AUTH_SCHEME=bearer/);
  // Pas le fichier-clé Anthropic (provider exclusif).
  assert.doesNotMatch(s, /ANTHROPIC_API_KEY_FILE/);
  // La VRAIE clé n'est jamais en -e (seulement le FICHIER).
  assert.doesNotMatch(s, /OPENAI_API_KEY=[^_]/);
});

test("buildSidecarRunArgs : provider anthropic (défaut) inchangé (rétro-compat claude)", () => {
  const s = buildSidecarRunArgs({
    sidecar: "gw", netExternal: "ext", label: "l",
    keyPath: "/run/key", maxRequests: 0, image: "boby/sandbox-auth-gateway:v1",
  }).join(" ");
  assert.match(s, /ANTHROPIC_API_KEY_FILE=\/run\/key/);
  assert.doesNotMatch(s, /BOBY_AUTH_GATEWAY_UPSTREAM_HOST/);
  assert.doesNotMatch(s, /BOBY_AUTH_GATEWAY_AUTH_SCHEME/);
});

test("buildSidecarRunArgs : rejette image/keyPath dangereux", () => {
  const base = { sidecar: "gw", netExternal: "ext", label: "l", keyPath: "/run/key", runToken: "rt", maxRequests: 0 };
  assert.throws(() => buildSidecarRunArgs({ ...base, image: "--privileged" }), SandboxGatewayError);
  assert.throws(() => buildSidecarRunArgs({ ...base, image: "ok", keyPath: "relative/key" }), SandboxGatewayError);
  assert.throws(() => buildSidecarRunArgs({ ...base, image: "ok", keyPath: "/a:b" }), SandboxGatewayError);
});

/** Mock runner : enregistre les commandes, "running"=true à l'inspect, status 0 sinon. */
function mockRunner(opts: { failOn?: string } = {}): { run: CmdRunner; calls: string[][] } {
  const calls: string[][] = [];
  const run: CmdRunner = (_bin, args) => {
    calls.push(args);
    const joined = args.join(" ");
    if (opts.failOn && joined.includes(opts.failOn)) return { status: 1, stdout: "", stderr: "boom" };
    if (args[0] === "inspect" && joined.includes("State.Running")) return { status: 0, stdout: "true\n", stderr: "" };
    return { status: 0, stdout: "", stderr: "" } as CmdResult;
  };
  return { run, calls };
}

test("setupSandboxGateway : séquence complète + handle correct (mock)", () => {
  const { run, calls } = mockRunner();
  let keyCleaned = false;
  const h = setupSandboxGateway({
    apiKey: "sk-ant-real", runId: "job-42", runToken: "rt-1", maxRequests: 10,
    deps: { run, sleep: () => {}, writeKey: () => ({ path: "/run/k/key", cleanup: () => { keyCleaned = true; } }) },
  });
  const seq = calls.map((c) => c.slice(0, 2).join(" "));
  assert.ok(seq.includes("image inspect"));
  assert.ok(seq.filter((s) => s === "network create").length === 2);
  assert.ok(calls.some((c) => c[0] === "run" && c.includes("-v") && c.includes("/run/k/key:/run/key:ro")));
  assert.ok(calls.some((c) => c[0] === "network" && c[1] === "connect"));
  assert.match(h.baseUrl, /^http:\/\/boby-sgw-.*:8791$/);
  assert.equal(h.runToken, "rt-1");
  assert.match(h.internalNetwork, /-int$/);
  h.teardown();
  assert.equal(keyCleaned, true);
});

test("setupSandboxGateway : FAIL-CLOSED — erreur réseau → teardown (clé nettoyée) + throw", () => {
  const { run } = mockRunner({ failOn: "network create" });
  let keyCleaned = false;
  assert.throws(
    () => setupSandboxGateway({
      apiKey: "sk-ant-real", runId: "job-x",
      deps: { run, sleep: () => {}, writeKey: () => ({ path: "/run/k/key", cleanup: () => { keyCleaned = true; } }) },
    }),
    SandboxGatewayError,
  );
  assert.equal(keyCleaned, true); // fail-closed : la clé est nettoyée
});

test("setupSandboxGateway : refuse une apiKey vide", () => {
  assert.throws(() => setupSandboxGateway({ apiKey: "", runId: "j" }), /apiKey manquante/);
});

test("setupSandboxGateway refuse tout mutateur sans runner lifecycle et writer dédiés", () => {
  assert.throws(
    () => setupSandboxGateway({ apiKey: "sentinel", runId: "job-no-runner" }),
    /runner lifecycle et writer de clé obligatoires/,
  );
});

test("le teardown refuse une terminaison Docker causalement inconnue", () => {
  const run: CmdRunner = () => ({
    status: null,
    signal: "SIGKILL",
    stdout: "",
    stderr: "",
  });
  assert.throws(
    () => strictCleanupGatewayByLabel("boby-sandbox-gw=test", run),
    /sans preuve causale/,
  );
});

test("teardown strict peut rejouer une lecture échouée avant toute mutation", () => {
  let listAttempts = 0;
  let removed = false;
  const run: CmdRunner = (_bin, args) => {
    if (args[0] === "ps") {
      listAttempts += 1;
      if (listAttempts === 1) return { status: 1, stdout: "", stderr: "transitoire" };
      return { status: 0, stdout: removed ? "" : "container-1\n", stderr: "" };
    }
    if (args[0] === "rm") {
      removed = true;
    }
    return { status: 0, stdout: "", stderr: "" };
  };
  strictCleanupGatewayByLabel("boby-sandbox-gw=test", run);
  assert.ok(listAttempts >= 2);
  assert.equal(removed, true);
});

test("teardown strict échoue après deux refus et ne fabrique aucun succès", () => {
  let removalAttempts = 0;
  const run: CmdRunner = (_bin, args) => {
    if (args[0] === "ps") return { status: 0, stdout: "container-1\n", stderr: "" };
    if (args[0] === "rm") {
      removalAttempts += 1;
      return { status: 1, stdout: "", stderr: "permanent" };
    }
    return { status: 0, stdout: "", stderr: "" };
  };
  assert.throws(
    () => strictCleanupGatewayByLabel("boby-sandbox-gw=test", run),
    /sans preuve causale \(docker-mutation-failed\)/,
  );
  assert.equal(removalAttempts, 1);
});

test("la clé n'est nettoyée qu'après un teardown Docker prouvé", () => {
  let failTeardown = false;
  let keyCleaned = false;
  const run: CmdRunner = (_bin, args) => {
    const joined = args.join(" ");
    if (args[0] === "inspect" && joined.includes("State.Running")) {
      return { status: 0, stdout: "true\n", stderr: "" };
    }
    if (failTeardown && args[0] === "ps") {
      return { status: 0, stdout: "container-1\n", stderr: "" };
    }
    if (failTeardown && args[0] === "rm") {
      return { status: 1, stdout: "", stderr: "bloqué" };
    }
    return { status: 0, stdout: "", stderr: "" };
  };
  const handle = setupSandboxGateway({
    apiKey: "sentinel-never-log",
    runId: "teardown-key-order",
    deps: {
      run,
      sleep: () => {},
      writeKey: () => ({ path: "/run/k/key", cleanup: () => { keyCleaned = true; } }),
    },
  });
  failTeardown = true;
  assert.throws(() => handle.teardown(), /sans preuve causale \(docker-mutation-failed\)/);
  assert.equal(keyCleaned, false);
});

test("makeWriteKey écrit en privé puis prouve la suppression", () => {
  const root = mkdtempSync(join(tmpdir(), "boby-sgw-key-test-"));
  try {
    const key = makeWriteKey(realpathSync(root))("sentinel-secret");
    assert.equal(readFileSync(key.path, "utf8"), "sentinel-secret");
    key.cleanup();
    assert.equal(existsSync(key.path), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
