import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { after, mock, test } from "node:test";

const root = mkdtempSync(join(tmpdir(), "boby-disabled-provider-"));
const bin = join(root, "bin");
const callLog = join(root, "calls.jsonl");
mkdirSync(bin, { mode: 0o700 });
mkdirSync(join(root, "home"), { mode: 0o700 });
writeFileSync(callLog, "");
// Tous les exécutables sont des enregistreurs locaux ; aucun CLI fournisseur.
for (const name of ["claude", "claude-custom", "codex", "gemini-recorder", "agy", "kimi", "grok", "docker", "ollama"]) {
  writeFileSync(join(bin, name), [
    `#!${process.execPath}`,
    'import { appendFileSync } from "node:fs";',
    `appendFileSync(${JSON.stringify(callLog)}, JSON.stringify({ name: ${JSON.stringify(name)}, args: process.argv.slice(2) }) + "\\n");`,
    'process.stdout.write("fixture-version\\n");',
    "",
  ].join("\n"), { mode: 0o700 });
}
process.env.PATH = bin;
process.env.HOME = join(root, "home");
process.env.NODE_ENV = "test";
process.env.BOBY_DB_PATH = join(root, "test.sqlite");
process.env.BOBY_DATA_ROOT = join(root, "data");
process.env.BOBY_LOG_DIR = join(root, "logs");
process.env.BOBY_AUDIT_JSONL_PATH = join(root, "audit.jsonl");
process.env.BOBY_KEYCHAIN_FILE = join(root, "keychain.json");
process.env.GEMINI_CLI = join(bin, "gemini-recorder");

const { buildApp, SESSION_COOKIE, SESSION_TTL } = await import("./app.ts");
const { createAuthSession } = await import("./db.ts");
const { listConnectors, setKilled } = await import("./connectors/registry.ts");
after(() => rmSync(root, { recursive: true, force: true }));

test("readiness et monitoring respectent le killswitch avant toute invocation Gemini", async () => {
  setKilled("gemini", true);
  const { app } = await buildApp({ port: 0, labIsolated: true });
  const cookie = `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}`;
  const connectors = listConnectors();
  const originals = connectors.map((connector) => connector.healthCheck);
  const preflights: string[] = [];
  try {
    const denied = await app.inject({ method: "GET", url: "/api/health/readiness" });
    assert.equal(denied.statusCode, 401);
    assert.equal(readFileSync(callLog, "utf8"), "");
    const first = await app.inject({ method: "GET", url: "/api/health/readiness", headers: { cookie } });
    assert.equal(first.statusCode, 200);
    assert.equal(first.json().cli.gemini, null);
    assert.equal(first.json().db, true);
    assert.equal(first.json().db_path_source, "BOBY_DB_PATH");
    const calls = readFileSync(callLog, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual(calls.map((call) => call.name).sort(), ["claude", "codex", "docker", "grok", "kimi", "ollama"]);
    assert.ok(calls.every((call) => JSON.stringify(call.args) === JSON.stringify(["--version"])));
    const cached = await app.inject({ method: "GET", url: "/api/health/readiness", headers: { cookie } });
    assert.equal(cached.statusCode, 200);
    assert.deepEqual(cached.json(), first.json());
    assert.equal(readFileSync(callLog, "utf8").trim().split("\n").length, calls.length);

    for (const connector of connectors) {
      connector.healthCheck = async () => {
        preflights.push(connector.id);
        return { ok: false, detail: "préflight simulé" };
      };
    }
    const health = await app.inject({ method: "GET", url: "/api/health/agents", headers: { cookie } });
    assert.equal(health.statusCode, 200);
    assert.equal(preflights.includes("gemini"), false);
    const gemini = health.json().agents.find((agent: { id: string }) => agent.id === "gemini");
    assert.equal(gemini.enabled, false);
    assert.equal(gemini.ok, false);
    assert.equal(gemini.inference_tested, false);
    assert.equal(gemini.detail, "Connecteur désactivé.");
  } finally {
    connectors.forEach((connector, index) => { connector.healthCheck = originals[index]!; });
    await app.close();
  }
});

test("le binaire Gemini par défaut reste désactivé en l'absence d'override CLI", async () => {
  setKilled("gemini", true);
  const savedGemini = process.env.GEMINI_CLI;
  const before = readFileSync(callLog, "utf8");
  delete process.env.GEMINI_CLI;
  const { app } = await buildApp({ port: 0, labIsolated: true });
  try {
    const cookie = `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}`;
    const ready = await app.inject({ method: "GET", url: "/api/health/readiness", headers: { cookie } });
    assert.equal(ready.statusCode, 200);
    assert.equal(ready.json().db, true);
    assert.equal(ready.json().db_path_source, "BOBY_DB_PATH");
    assert.equal(ready.json().cli.gemini, null);
    const calls = readFileSync(callLog, "utf8").slice(before.length).trim().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual(calls.map((call) => call.name).sort(), ["claude", "codex", "docker", "grok", "kimi", "ollama"]);
  } finally {
    process.env.GEMINI_CLI = savedGemini!;
    await app.close();
  }
});

for (const initiallyKilled of [false, true]) {
  test(`readiness invalide son cache dès que le killswitch passe à ${!initiallyKilled}`, async () => {
    // Le seul exécutable visé est l'enregistreur privé défini plus haut.
    setKilled("gemini", initiallyKilled);
    const { app } = await buildApp({ port: 0, labIsolated: true });
    const cookie = `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}`;
    const calls = () => readFileSync(callLog, "utf8").trim().split("\n")
      .filter(Boolean).map((line) => JSON.parse(line))
      .filter((call) => call.name === "gemini-recorder").length;
    try {
      const first = await app.inject({ method: "GET", url: "/api/health/readiness", headers: { cookie } });
      assert.equal(first.statusCode, 200);
      assert.equal(first.json().cli.gemini, initiallyKilled ? null : true);
      const count = calls();
      setKilled("gemini", !initiallyKilled);
      const changed = await app.inject({ method: "GET", url: "/api/health/readiness", headers: { cookie } });
      assert.equal(changed.statusCode, 200);
      assert.equal(changed.json().cli.gemini, initiallyKilled ? true : null);
      assert.equal(calls(), count + (initiallyKilled ? 1 : 0));
      const cached = await app.inject({ method: "GET", url: "/api/health/readiness", headers: { cookie } });
      assert.deepEqual(cached.json(), changed.json());
      assert.equal(calls(), count + (initiallyKilled ? 1 : 0));
    } finally {
      setKilled("gemini", true);
      await app.close();
    }
  });
}

test("readiness masque une sonde désactivée pendant l'attente d'une autre sonde", async () => {
  setKilled("gemini", false);
  const { app } = await buildApp({ port: 0, labIsolated: true });
  const cookie = `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}`;
  let unblock: (() => void) | undefined;
  let observed!: () => void;
  const waiting = new Promise<void>((resolve) => { observed = resolve; });
  const calls: string[] = [];
  // Aucun processus n'est créé : les événements de fin sont contrôlés par le test.
  const spawner = mock.method(childProcess, "spawn", (command: string) => {
    calls.push(command);
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    });
    const finish = () => { child.stdout.end(); child.stderr.end(); child.emit("close", 0); };
    if (command === "ollama") { unblock = finish; queueMicrotask(observed); }
    else queueMicrotask(finish);
    return child as unknown as childProcess.ChildProcess;
  });
  syncBuiltinESMExports();
  try {
    const pending = app.inject({ method: "GET", url: "/api/health/readiness", headers: { cookie } }).then((response) => response);
    await waiting;
    assert.ok(calls.includes(process.env.GEMINI_CLI!));
    setKilled("gemini", true);
    unblock!();
    const response = await pending;
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().cli.gemini, null);
  } finally {
    spawner.mock.restore();
    syncBuiltinESMExports();
    setKilled("gemini", true);
    await app.close();
  }
});

test("readiness recontrôle un binaire changé et conserve l'expiration de trente secondes", async () => {
  setKilled("gemini", false);
  const originalCli = process.env.GEMINI_CLI;
  const { app } = await buildApp({ port: 0, labIsolated: true });
  const cookie = `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}`;
  const now = Date.now();
  let clock: ReturnType<typeof mock.method> | undefined;
  try {
    const first = await app.inject({ method: "GET", url: "/api/health/readiness", headers: { cookie } });
    assert.equal(first.json().cli.gemini, true);
    process.env.GEMINI_CLI = join(bin, "fixture-absente");
    const changed = await app.inject({ method: "GET", url: "/api/health/readiness", headers: { cookie } });
    assert.equal(changed.json().cli.gemini, false);
    const before = readFileSync(callLog, "utf8");
    clock = mock.method(Date, "now", () => now + 31_000);
    const expired = await app.inject({ method: "GET", url: "/api/health/readiness", headers: { cookie } });
    assert.equal(expired.json().cli.gemini, false);
    const freshCalls = readFileSync(callLog, "utf8").slice(before.length).trim().split("\n")
      .filter(Boolean).map((line) => JSON.parse(line).name).sort();
    assert.deepEqual(freshCalls, ["claude", "codex", "docker", "grok", "kimi", "ollama"]);
  } finally {
    clock?.mock.restore();
    process.env.GEMINI_CLI = originalCli!;
    setKilled("gemini", true);
    await app.close();
  }
});

test("readiness sonde Grok et le binaire réellement configuré de chaque CLI", async () => {
  setKilled("gemini", true);
  const saved = process.env.CLAUDE_CLI;
  process.env.CLAUDE_CLI = join(bin, "claude-custom");
  const before = readFileSync(callLog, "utf8");
  const { app } = await buildApp({ port: 0, labIsolated: true });
  try {
    const cookie = `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}`;
    const ready = await app.inject({ method: "GET", url: "/api/health/readiness", headers: { cookie } });
    assert.equal(ready.statusCode, 200);
    assert.equal(ready.json().cli.grok_api, true);
    assert.equal(ready.json().cli.claude, true);
    const names = readFileSync(callLog, "utf8").slice(before.length).trim().split("\n")
      .filter(Boolean).map((line) => JSON.parse(line).name);
    assert.ok(names.includes("claude-custom"));
    assert.equal(names.includes("claude"), false);
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_CLI;
    else process.env.CLAUDE_CLI = saved;
    await app.close();
  }
});

test("les endpoints de version exposent la même révision de release", async () => {
  const { app } = await buildApp({ port: 0, labIsolated: true });
  try {
    const cookie = `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}`;
    const health = await app.inject({ method: "GET", url: "/health" });
    const version = await app.inject({ method: "GET", url: "/api/version", headers: { cookie } });
    assert.equal(health.statusCode, 200);
    assert.equal(version.statusCode, 200);
    assert.equal(health.json().ok, true);
    assert.equal(health.json().version, version.json().version);
    assert.equal(health.json().revision, version.json().revision);
    assert.ok(health.json().revision === null || /^[a-f0-9]{40}$/.test(health.json().revision));
    assert.equal(typeof version.json().build_id, "string");
  } finally { await app.close(); }
});
