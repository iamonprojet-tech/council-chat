// Moteur — étape VERIFY : détection de commande + exécution (pass/fail/skip).

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.BOBY_DB_PATH = join(mkdtempSync(join(tmpdir(), "boby-verify-")), "test.sqlite");

const {
  assertAuthenticVerifyResult,
  detectVerifyCommand,
  runWorkspaceVerify,
  isVerifyEnabled,
  getVerifyIsolation,
} = await import("./verify_step.ts");

function tmp(): string {
  return mkdtempSync(join(tmpdir(), "boby-verify-ws-"));
}

function npmTestWs(): string {
  const d = tmp();
  writeFileSync(join(d, "package.json"), JSON.stringify({ name: "t", scripts: { test: "node -e \"process.exit(0)\"" } }));
  return d;
}

function okSandboxResult() {
  return {
    ok: true, exitCode: 0, signal: null, timedOut: false,
    stdout: "tests passed", stderr: "", stdoutTruncated: false, stderrTruncated: false, durationMs: 5,
  };
}

test("detectVerifyCommand : package.json test > build > lint", () => {
  const d = tmp();
  writeFileSync(join(d, "package.json"), JSON.stringify({ scripts: { test: "node -e 0" } }));
  assert.deepEqual(detectVerifyCommand(d), ["npm", "test", "--silent"]);

  const d2 = tmp();
  writeFileSync(join(d2, "package.json"), JSON.stringify({ scripts: { build: "tsc" } }));
  assert.deepEqual(detectVerifyCommand(d2), ["npm", "run", "build", "--silent"]);

  const d3 = tmp();
  writeFileSync(join(d3, "package.json"), JSON.stringify({ scripts: { test: "echo \"Error: no test specified\" && exit 1" } }));
  assert.equal(detectVerifyCommand(d3), null, "placeholder npm init test ignoré");
});

test("detectVerifyCommand : Makefile:test et pytest", () => {
  const dm = tmp();
  writeFileSync(join(dm, "Makefile"), "test:\n\t@echo ok\n");
  assert.deepEqual(detectVerifyCommand(dm), ["make", "test"]);

  const dp = tmp();
  mkdirSync(join(dp, "tests"));
  assert.deepEqual(detectVerifyCommand(dp), ["python3", "-m", "pytest", "-q"]);
});

test("detectVerifyCommand : rien détecté → null", () => {
  assert.equal(detectVerifyCommand(tmp()), null);
});

test("runWorkspaceVerify : skip propre si aucune commande", async () => {
  const r = await runWorkspaceVerify(tmp());
  assert.equal(r.ran, false);
  assert.equal(r.ok, true);
  assert.equal(r.cwd, null);
  assert.match(r.summary, /aucun test/i);
});

test("runWorkspaceVerify : PASS quand le test sort 0", async () => {
  const d = tmp();
  writeFileSync(join(d, "package.json"), JSON.stringify({ name: "t", scripts: { test: "node -e \"process.exit(0)\"" } }));
  const r = await runWorkspaceVerify(d, undefined, {
    isolation: "sandbox",
    sandboxReady: () => true,
    canonicalize: () => d,
    sandboxRunner: async () => okSandboxResult(),
  });
  assert.equal(r.ran, true);
  assert.equal(r.ok, true, `attendu PASS, sortie: ${r.summary}`);
  assert.equal(r.command, "npm test --silent");
  assert.equal(r.cwd, d);
  assert.equal(r.isolated, true);
  assert.throws(
    () => assertAuthenticVerifyResult(r),
    /sandbox runtime observée/,
    "un runner injecté ne peut pas produire une preuve VERIFIED",
  );
});

test("VERIFY conserve l'identité d'entrée attestée par le runner isolé", async () => {
  const d = npmTestWs();
  const contentIdentity = "a".repeat(64);
  const r = await runWorkspaceVerify(d, undefined, {
    sandboxReady: () => true,
    canonicalize: () => d,
    sandboxRunner: async () => ({ ...okSandboxResult(), contentIdentity }),
  });
  assert.equal((r as typeof r & { contentIdentity?: string }).contentIdentity, contentIdentity);
  assert.equal(r.ok, true);
  assert.throws(() => assertAuthenticVerifyResult(r), /sandbox runtime observée/);
});

test("runWorkspaceVerify : ÉCHEC quand le test sort 1", async () => {
  const d = tmp();
  writeFileSync(join(d, "package.json"), JSON.stringify({ name: "t", scripts: { test: "node -e \"process.exit(1)\"" } }));
  const r = await runWorkspaceVerify(d, undefined, {
    isolation: "sandbox",
    sandboxReady: () => true,
    canonicalize: () => d,
    sandboxRunner: async () => ({ ...okSandboxResult(), ok: false, exitCode: 1 }),
  });
  assert.equal(r.ran, true);
  assert.equal(r.ok, false, "attendu ÉCHEC");
  assert.equal(r.cwd, d);
});

test("isVerifyEnabled : défaut true", () => {
  assert.equal(isVerifyEnabled(), true);
});

// --- 2.2 Isolation de l'exécution verify -----------------------------------

test("getVerifyIsolation : défaut sandbox", () => {
  assert.equal(getVerifyIsolation(), "sandbox");
});

test("sandbox prête + npm → exécution ISOLÉE avec une borne adaptée à la suite boby", async () => {
  const d = npmTestWs();
  let sandboxCalled: { repoPathCanonical: string; commandKey: string; timeoutMs?: number } | null = null;
  const r = await runWorkspaceVerify(d, undefined, {
    isolation: "auto",
    sandboxReady: () => true,
    canonicalize: () => "/canonical/repo",
    sandboxRunner: async (input) => { sandboxCalled = input; return okSandboxResult(); },
  });
  assert.equal(r.isolated, true, "doit tourner dans le conteneur");
  assert.equal(r.ran, true);
  assert.equal(r.ok, true);
  assert.equal(r.cwd, "/canonical/repo");
  assert.ok(sandboxCalled, "le runner sandbox doit être appelé");
  const called = sandboxCalled as unknown as { repoPathCanonical: string; commandKey: string; timeoutMs?: number };
  assert.equal(called.commandKey, "npm.test");
  assert.equal(called.repoPathCanonical, "/canonical/repo");
  assert.equal(called.timeoutMs, 15 * 60_000);
  assert.ok(!/HÔTE/.test(r.summary), "pas de mention hôte quand isolé");
});

test("mode auto historique + sandbox indisponible → REFUSÉ (jamais d'hôte)", async () => {
  const d = npmTestWs();
  let sandboxCalled = false;
  const r = await runWorkspaceVerify(d, undefined, {
    isolation: "auto",
    sandboxReady: () => false,
    sandboxRunner: async () => { sandboxCalled = true; return okSandboxResult(); },
  });
  assert.equal(sandboxCalled, false, "sandbox pas prête → pas d'appel conteneur");
  assert.equal(r.isolated, false);
  assert.equal(r.ran, false);
  assert.equal(r.ok, false);
  assert.equal(r.cwd, null);
  assert.match(r.summary, /REFUS/i);
});

test("mode sandbox + sandbox indisponible → exécution REFUSÉE (aucun exec hôte)", async () => {
  const d = npmTestWs();
  let sandboxCalled = false;
  const r = await runWorkspaceVerify(d, undefined, {
    isolation: "sandbox",
    sandboxReady: () => false,
    sandboxRunner: async () => { sandboxCalled = true; return okSandboxResult(); },
  });
  assert.equal(sandboxCalled, false);
  assert.equal(r.ran, false, "mode sandbox ne doit JAMAIS exécuter sur l'hôte");
  assert.equal(r.ok, false);
  assert.equal(r.cwd, null);
  assert.equal(r.isolated, false);
  assert.match(r.summary, /REFUS/i);
});

test("une cage refusée sans diagnostic reste non vérifiée avec un motif explicite", async () => {
  const result = await runWorkspaceVerify(npmTestWs(), undefined, {
    sandboxReady: () => false,
    sandboxUnreadyReason: () => null,
    sandboxRunner: async () => { assert.fail("une cage indisponible ne doit jamais être invoquée"); },
  });
  assert.equal(result.ran, false);
  assert.equal(result.ok, false);
  assert.equal(result.stderr, "sandbox indisponible");
  assert.match(result.summary, /REFUSÉE/);
});

test("mode sandbox + make → exécution isolée", async () => {
  const dm = tmp();
  writeFileSync(join(dm, "Makefile"), "test:\n\t@echo ok\n");
  let commandKey = "";
  const r = await runWorkspaceVerify(dm, undefined, {
    isolation: "sandbox", sandboxReady: () => true, canonicalize: () => dm,
    sandboxRunner: async (input) => { commandKey = input.commandKey; return okSandboxResult(); },
  });
  assert.equal(r.ran, true);
  assert.equal(r.ok, true);
  assert.equal(r.cwd, dm);
  assert.equal(r.isolated, true);
  assert.equal(commandKey, "make.test");
});

test("mode host historique → REFUSÉ (option non sécurisée neutralisée)", async () => {
  const d = npmTestWs();
  const r = await runWorkspaceVerify(d, undefined, {
    isolation: "host",
    sandboxReady: () => false,
    sandboxRunner: async () => { throw new Error("ne doit pas être appelé"); },
  });
  assert.equal(r.isolated, false);
  assert.equal(r.ran, false);
  assert.equal(r.ok, false);
  assert.equal(r.cwd, null);
  assert.match(r.summary, /REFUS/i);
});

test("le signal d'annulation est transmis au runner sandbox (régression Codex P2)", async () => {
  const d = npmTestWs();
  const ac = new AbortController();
  let seenSignal: AbortSignal | undefined;
  await runWorkspaceVerify(d, ac.signal, {
    isolation: "auto",
    sandboxReady: () => true,
    canonicalize: () => "/canonical/repo",
    sandboxRunner: async (input) => { seenSignal = input.signal; return okSandboxResult(); },
  });
  assert.equal(seenSignal, ac.signal, "le runner sandbox doit recevoir l'AbortSignal");
});

test("mode auto + sandbox throw (race) → REFUSÉ sans repli hôte", async () => {
  const d = npmTestWs();
  const r = await runWorkspaceVerify(d, undefined, {
    isolation: "auto",
    sandboxReady: () => true,
    canonicalize: () => "/canonical/repo",
    sandboxRunner: async () => { throw new Error("SandboxNotReady race"); },
  });
  assert.equal(r.isolated, false);
  assert.equal(r.ran, false);
  assert.equal(r.ok, false);
  assert.equal(r.cwd, null);
  assert.match(r.summary, /REFUS/i);
});
