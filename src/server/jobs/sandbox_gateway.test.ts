// Tests de la topologie cage+gateway (P0 brique 4). Builders purs + setup mocké
// (aucun docker réel). L'e2e réel est deploy/sandbox/e2e-gateway-sandbox.sh.

import { strict as assert } from "node:assert";
import { test } from "node:test";

import {
  gatewayResourceNames,
  buildSidecarRunArgs,
  setupSandboxGateway,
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
    keyPath: "/run/sgw/key", runToken: "rt", maxRequests: 50, image: "boby/sandbox-auth-gateway:v1",
  });
  const s = args.join(" ");
  assert.match(s, /-v \/run\/sgw\/key:\/run\/key:ro/);
  assert.match(s, /ANTHROPIC_API_KEY_FILE=\/run\/key/);
  assert.match(s, /BOBY_AUTH_GATEWAY_TOKEN=rt/);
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
    keyPath: "/run/sgw/key", runToken: "rt", maxRequests: 50, image: "boby/sandbox-auth-gateway:v1",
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
    keyPath: "/run/key", runToken: "rt", maxRequests: 0, image: "boby/sandbox-auth-gateway:v1",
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
