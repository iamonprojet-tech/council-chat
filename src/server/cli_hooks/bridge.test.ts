// Spec 008 — façade : gate OFF → null, pont absent → null, démarrage/arrêt, repli de chemin socket.
import { strict as assert } from "node:assert";
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-hk-facade-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
process.env.BOBY_DATA_ROOT = join(TMP, "data");
process.env.NODE_ENV = "test";

const { db, setSetting, listAuditEvents } = await import("../db.ts");
const {
  RUN_RETENTION_DAYS,
  _setCliHooksBridgeForTest,
  cliHooksStatus,
  getCliHooksBridge,
  registerCliRun,
  resolveBridgeSocketPath,
  startCliHooksBridge,
  stopCliHooksBridge,
} = await import("./bridge.ts");
const { insertCliHookRun, getCliHookRun } = await import("./store.ts");
type ServerEvent = import("../protocol.ts").ServerEvent;

after(async () => {
  await stopCliHooksBridge();
  try { db.close(); } catch { /* ignore */ }
  rmSync(TMP, { recursive: true, force: true });
});

test("resolveBridgeSocketPath : chemin court conservé ; chemin > 100 octets → repli temporaire 0700", () => {
  const short = join(TMP, "s.sock");
  assert.deepEqual(resolveBridgeSocketPath(short), { path: short, fallback: false });
  const long = join(TMP, "x".repeat(120), "bridge.sock");
  const r = resolveBridgeSocketPath(long);
  assert.equal(r.fallback, true);
  assert.notEqual(r.path, long);
  assert.ok(Buffer.byteLength(r.path, "utf8") <= 100);
  assert.match(r.path, /boby-hk-.*bridge\.sock$/);
});

test("registerCliRun : null tant que le pont n'est pas démarré, même gate ON ; statut cohérent", () => {
  setSetting("cli_hooks.enabled", "true");
  assert.equal(getCliHooksBridge(), null);
  assert.equal(registerCliRun({ runId: "no-bridge", kind: "executor" }), null);
  const status = cliHooksStatus();
  assert.equal(status.enabled, true);
  assert.equal(status.listening, false);
  assert.equal(status.active_runs, 0);
  assert.equal(status.socket_path_fallback, false);
  setSetting("cli_hooks.enabled", "false");
});

test("startCliHooksBridge : purge des dossiers orphelins et des runs > 30 jours, socket à l'écoute, idempotent", async () => {
  const runsRoot = join(TMP, "data", "cli-hooks", "runs");
  mkdirSync(join(runsRoot, "orphan-run"), { recursive: true });
  writeFileSync(join(runsRoot, "orphan-run", "shim.cjs"), "// orphan");
  insertCliHookRun({
    runId: "ancient", kind: "job", tokenSha256: "00".repeat(32), enforce: false,
    startedAt: new Date(Date.now() - (RUN_RETENTION_DAYS + 1) * 86_400_000).toISOString(),
  });
  insertCliHookRun({ runId: "recent", kind: "job", tokenSha256: "11".repeat(32), enforce: false, startedAt: new Date().toISOString() });
  const emitted: ServerEvent[] = [];
  const server = await startCliHooksBridge((e) => { emitted.push(e); }, { socketPath: join(TMP, "b.sock") });
  assert.equal(server.listening, true);
  assert.equal(getCliHooksBridge(), server);
  assert.equal(await startCliHooksBridge(() => {}), server, "second démarrage = même instance");
  assert.equal(existsSync(join(runsRoot, "orphan-run")), false);
  assert.equal(getCliHookRun("ancient"), null);
  assert.ok(getCliHookRun("recent"));
  assert.equal(cliHooksStatus().listening, true);

  // Gate OFF → null malgré le pont ; gate ON → poignée ; observeOnly force enforce=false.
  assert.equal(registerCliRun({ runId: "gate-off", kind: "executor" }), null);
  setSetting("cli_hooks.enabled", "true");
  setSetting("cli_hooks.enforce", "true");
  const h = registerCliRun({ runId: "gate-on", kind: "executor" });
  assert.ok(h);
  assert.equal(h.enforce, true);
  const obs = registerCliRun({ runId: "gate-obs", kind: "agentic", observeOnly: true });
  assert.ok(obs);
  assert.equal(obs.enforce, false);
  assert.equal(cliHooksStatus().active_runs, 2);
  // Un runId invalide ne remonte jamais d'exception vers le site de spawn : null + log.
  assert.equal(registerCliRun({ runId: "pas valide !", kind: "executor" }), null);
  h.finish(0);
  obs.finish(0);
  setSetting("cli_hooks.enforce", "false");
  setSetting("cli_hooks.enabled", "false");

  await stopCliHooksBridge();
  assert.equal(getCliHooksBridge(), null);
  assert.equal(existsSync(join(TMP, "b.sock")), false);
  assert.equal(cliHooksStatus().listening, false);
  await stopCliHooksBridge();
  assert.equal(listAuditEvents(50).some((e) => e.kind === "cli_hooks.settings"), false, "la façade n'audite pas, seule la route le fait");
});

test("_setCliHooksBridgeForTest : refusé hors NODE_ENV=test", () => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    assert.throws(() => _setCliHooksBridgeForTest(null), /réservé aux tests/);
  } finally {
    process.env.NODE_ENV = previous;
  }
});
