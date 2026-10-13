import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { mock } from "node:test";
import type { Connector, HealthStatus } from "./types.ts";

const scratch = mkdtempSync(join(tmpdir(), "boby-request-admission-"));
process.env.BOBY_DATA_ROOT = scratch;
process.env.BOBY_DB_PATH = join(scratch, "test.sqlite");
process.env.BOBY_KEYCHAIN_FILE = join(scratch, "keychain.json");
process.env.BOBY_LOG_DIR = join(scratch, "logs");
process.env.BOBY_AUDIT_JSONL_PATH = join(scratch, "audit.jsonl");
const registry = await import("./registry.ts");
const breaker = await import("../health/circuit_breaker.ts");

function fixture(input: { id?: string; health?: HealthStatus; onHealth?: () => void; onSend?: () => void; onReply?: () => void } = {}): Connector {
  return { id: input.id ?? "admission-fixture", displayName: "Fixture", tier: 1, kind: "test",
    requiresManualLogin: () => false, supportsGroupDebate: () => true, supportsStreaming: () => true,
    healthCheck: async () => { input.onHealth?.(); return input.health ?? { ok: true, available: true, authenticated: true, detail: "fixture" }; },
    sendMessage: async () => { input.onSend?.(); return { connectorId: input.id ?? "admission-fixture", internal: null }; },
    async *fetchReply() { yield { delta: "résultat" }; input.onReply?.(); },
  };
}
test.beforeEach(() => { registry._resetInferenceHealthForTest(); breaker._resetAllForTest(); });

test("une preuve expirée conserve une demande possible sans sonde payante", async () => {
  let sent = 0;
  const c = fixture({ onSend: () => sent++ });
  const now = Date.now();
  const clock = mock.method(Date, "now", () => now);
  try {
    registry.markConnectorInferenceSuccess(c);
    clock.mock.mockImplementation(() => now + registry.INFERENCE_HEALTH_TTL_MS + 1000);
    assert.equal(registry.isConnectorOperational(c), false);
    const info = await registry.connectorInfo(c);
    assert.equal(info.health?.ok, false);
    assert.equal(info.request_ready, true);
    const prepared = await registry.prepareConnectorRequest(c);
    assert.ok(prepared);
    assert.equal(sent, 0);
    const handle = await prepared.sendMessage({ prompt: "demande", history: [] });
    let output = "";
    for await (const chunk of prepared.fetchReply(handle)) output += chunk.delta;
    assert.equal(output, "résultat");
    assert.equal(sent, 1);
  } finally { clock.mock.restore(); }
});

test("les vrais refus restent bloquants", async () => {
  for (const health of [{ ok: false, detail: "absent" }, { ok: true, authenticated: false, detail: "refus" }, { ok: true, needsLogin: true, detail: "connexion requise" }, { ok: true, failed: true, detail: "échec connu" }]) {
    registry._resetInferenceHealthForTest();
    assert.equal(await registry.prepareConnectorRequest(fixture({ health })), null);
  }
  registry._resetInferenceHealthForTest();
  const c = fixture();
  registry.setKilled(c.id, true);
  assert.equal(await registry.prepareConnectorRequest(c), null);
  registry.setKilled(c.id, false);
  registry.setCooldown(c.id, Date.now() + 60_000);
  assert.equal(await registry.prepareConnectorRequest(c), null);
  registry.clearCooldown(c.id);
  for (let i = 0; i < 3; i++) breaker.recordFailure(c.id, new Error("fixture"));
  assert.equal(await registry.prepareConnectorRequest(c), null);
});

test("une connexion Codex modifiée pendant le préflight ou avant l'envoi reste refusée", async () => {
  const changed = fixture({ id: "codex", onHealth: () => registry.invalidateCodexInference() });
  assert.equal(await registry.prepareConnectorRequest(changed), null);
  const prepared = await registry.prepareConnectorRequest(fixture({ id: "codex" }));
  assert.ok(prepared);
  registry.invalidateCodexInference();
  await assert.rejects(prepared.sendMessage({ prompt: "demande", history: [] }), registry.ConnectorAdmissionError);
});

test("un flux terminé sous une autre connexion ne peut valider la nouvelle identité", async () => {
  const prepared = await registry.prepareConnectorRequest(fixture({ id: "codex", onReply: () => registry.invalidateCodexInference() }));
  assert.ok(prepared);
  const handle = await prepared.sendMessage({ prompt: "demande", history: [] });
  await assert.rejects(async () => { for await (const _chunk of prepared.fetchReply(handle)) { /* consume */ } }, registry.ConnectorAdmissionError);
  assert.equal(registry.isConnectorOperational(fixture({ id: "codex" })), false);
});

test("un ancien préflight négatif ou en erreur ne contamine pas la nouvelle connexion", async () => {
  for (const throws of [false, true]) {
    const c = fixture({ id: "codex", health: { ok: false, authenticated: false, detail: "ancienne identité" }, onHealth: () => {
      registry.invalidateCodexInference();
      if (throws) throw new Error("ancienne identité");
    } });
    assert.equal(await registry.prepareConnectorRequest(c), null);
    const after = await registry.connectorInfo(c, false);
    assert.equal(after.health?.failed, false);
    assert.equal(after.health?.authenticated, null);
  }
});

test("une demande déjà annulée n'est jamais envoyée au fournisseur", async () => {
  let sends = 0;
  const prepared = await registry.prepareConnectorRequest(fixture({ onSend: () => sends++ }));
  assert.ok(prepared);
  await assert.rejects(prepared.sendMessage({ prompt: "annulée", history: [], signal: AbortSignal.abort() }));
  assert.equal(sends, 0);
});

test("une ancienne sonde ne dégrade pas la nouvelle connexion admise", async () => {
  let release!: () => void;
  let entered!: () => void;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  const started = new Promise<void>((resolve) => { entered = resolve; });
  const old = fixture({ id: "codex" });
  old.fetchReply = async function* () { entered(); await waiting; yield { delta: "BOBY_HEALTH_OK" }; };
  const probe = registry.probeConnectorInference(old);
  await started;
  registry.invalidateCodexInference();
  const current = await registry.prepareConnectorRequest(fixture({ id: "codex" }));
  assert.ok(current);
  release();
  await probe;
  assert.equal((await registry.connectorInfo(old, false)).health?.failed, false);
  assert.doesNotThrow(() => registry.assertConnectorRequestCurrent(current));
});

test("un ancien préflight de sonde négatif ne dégrade pas la nouvelle identité", async () => {
  const old = fixture({ id: "codex", health: { ok: false, authenticated: false, detail: "ancien compte" }, onHealth: () => registry.invalidateCodexInference() });
  await registry.probeConnectorInference(old);
  const state = await registry.connectorInfo(old, false);
  assert.equal(state.health?.failed, false);
  assert.equal(state.health?.authenticated, null);
});

test("une sonde ne part pas malgré ok si le préflight exige une connexion ou refuse la disponibilité", async () => {
  for (const refusal of [{ needsLogin: true }, { authenticated: false }, { available: false }]) {
    registry._resetInferenceHealthForTest();
    let sends = 0;
    const c = fixture({ health: { ok: true, failed: false, detail: "refus explicite", ...refusal }, onSend: () => sends++ });
    const health = await registry.probeConnectorInference(c);
    assert.equal(health.ok, false);
    assert.equal(sends, 0);
  }
});


test("une sonde remplacée sans cache de santé ne valide pas la nouvelle identité", async () => {
  let sends=0;
  const old=fixture({id:"codex",onSend:()=>sends++,onHealth:()=>{
    registry.invalidateCodexInference();registry._resetInferenceHealthForTest();
  }});
  const health=await registry.probeConnectorInference(old);
  assert.equal(health.ok,false);assert.equal(health.inference_tested,false);
  assert.equal(health.failed,false);assert.equal(sends,0);
  assert.match(health.detail,/inférence non testée/);
});

test("un arrêt déjà demandé refuse le préflight sans appeler le connecteur", async () => {
  let healthCalls = 0;
  const controller = new AbortController();
  controller.abort(new Error("cancelled-before-preflight"));
  await assert.rejects(registry.prepareConnectorRequest(fixture({ onHealth: () => healthCalls++ }), controller.signal), /cancelled-before-preflight/);
  assert.equal(healthCalls, 0);
});

test("un préflight arrêté se termine sans attendre et sa réponse tardive ne dégrade pas le suivant", async () => {
  let release!: (health: HealthStatus) => void;
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const c = fixture();
  c.healthCheck = () => { entered(); return new Promise(resolve => { release = resolve; }); };
  const controller = new AbortController();
  const pending = registry.prepareConnectorRequest(c, controller.signal);
  await started;
  controller.abort(new Error("cancelled-pending-preflight"));
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await assert.rejects(Promise.race([pending, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error("preflight did not settle after cancellation")), 300);
    })]), /cancelled-pending-preflight/);
    const next = await registry.prepareConnectorRequest(fixture());
    assert.ok(next);
    registry.markConnectorInferenceSuccess(next);
    release({ ok: false, available: false, authenticated: false, failed: true, detail: "late old failure" });
    await new Promise(resolve => setImmediate(resolve));
    assert.doesNotThrow(() => registry.assertConnectorRequestCurrent(next));
    assert.equal(registry.isConnectorOperational(fixture()), true);
  } finally {
    clearTimeout(timeout);
    release({ ok: false, detail: "cleanup" });
    await pending.catch(() => {});
  }
});

test("une annulation pendant le healthCheck synchrone est observée et nettoie son écouteur", async () => {
  const controller = new AbortController();
  const c = fixture({ onHealth: () => controller.abort(new Error("cancelled-in-health-check")) });
  await assert.rejects(registry.prepareConnectorRequest(c, controller.signal), /cancelled-in-health-check/);
  assert.equal(registry.isConnectorOperational(c), false);
});

test("un échec tardif après annulation est consommé sans rejet non géré", async () => {
  const controller = new AbortController();
  let rejectHealth!: (error: Error) => void;
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const c = fixture();
  c.healthCheck = () => { entered(); return new Promise((_, reject) => { rejectHealth = reject; }); };
  const pending = registry.prepareConnectorRequest(c, controller.signal);
  await started;
  controller.abort(new Error("cancelled-before-late-error"));
  await assert.rejects(pending, /cancelled-before-late-error/);
  rejectHealth(new Error("late health error"));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(registry.isConnectorOperational(c), false);
});


test("review25: une panne voisine ne coupe pas un flux déjà envoyé", async () => {
  const c=fixture({id:"review25-concurrent"});
  c.fetchReply=async function* () {
    yield {delta:"début "};
    registry.markConnectorInferenceFailure(c,new Error("fixture 503 voisin"));
    registry.setCooldown(c.id,Date.now()+60_000);
    for(let i=0;i<3;i++)breaker.recordFailure(c.id,new Error("fixture voisin"));
    yield {delta:"fin"};
  };
  const prepared=await registry.prepareConnectorRequest(c);assert.ok(prepared);
  const handle=await prepared.sendMessage({prompt:"fixture",history:[]});
  let text="";for await(const chunk of prepared.fetchReply(handle))text+=chunk.delta;
  assert.equal(text,"début fin");
  assert.doesNotThrow(()=>registry.assertConnectorRequestCurrent(prepared));
  assert.equal(await registry.prepareConnectorRequest(c),null);
  registry.clearCooldown(c.id);
});

test("review25: un refus survenu avant envoi reste bloquant",async()=>{
 const c=fixture();const prepared=await registry.prepareConnectorRequest(c);assert.ok(prepared);
 registry.markConnectorInferenceFailure(c,new Error("fixture avant envoi"));
 await assert.rejects(prepared.sendMessage({prompt:"fixture",history:[]}),registry.ConnectorAdmissionError);
});

test("review25: une désactivation explicite coupe encore le flux",async()=>{
 const c=fixture({onReply:()=>registry.setKilled("admission-fixture",true)});
 const prepared=await registry.prepareConnectorRequest(c);assert.ok(prepared);
 try {
  const handle=await prepared.sendMessage({prompt:"fixture",history:[]});
  await assert.rejects(async()=>{for await(const _ of prepared.fetchReply(handle)){}},registry.ConnectorAdmissionError);
 }finally{registry.setKilled(c.id,false);}
});
