import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { mock } from "node:test";

const scratch = mkdtempSync(join(tmpdir(), "boby-orchestrator-admission-"));
process.env.BOBY_DATA_ROOT = scratch;
process.env.BOBY_DB_PATH = join(scratch, "test.sqlite");
process.env.BOBY_KEYCHAIN_FILE = join(scratch, "keychain.json");
process.env.BOBY_LOG_DIR = join(scratch, "logs");
process.env.BOBY_AUDIT_JSONL_PATH = join(scratch, "audit.jsonl");
const db = await import("../../src/server/db.ts");
const registry = await import("../../src/server/connectors/registry.ts");
const breaker = await import("../../src/server/health/circuit_breaker.ts");
const { runTurn } = await import("../../src/server/orchestrator.ts");
type Event = import("../../src/server/protocol.ts").ServerEvent;
const c = registry.getConnector("codex")!;
let sent = 0;

test.beforeEach(() => {
  registry._resetInferenceHealthForTest();
  breaker._resetAllForTest();
  registry.setKilled(c.id, false);
  sent = 0;
  mock.method(c, "healthCheck", async () => ({ ok: true, available: true, authenticated: true, detail: "fixture locale" }));
  mock.method(c, "sendMessage", async () => { sent++; return { connectorId: c.id, internal: null }; });
  mock.method(c, "fetchReply", async function* () { yield { delta: "Réponse déterministe du fournisseur simulé." }; });
  for (const key of ["boby_context.enabled", "memory_v2.enabled", "answer.search_grounding.enabled", "agency.enabled"]) db.setSetting(key, "false");
});
test.afterEach(() => { mock.restoreAll(); registry.setKilled(c.id, false); });

async function turn(onEvent: (e: Event) => void = () => {}, signal?: AbortSignal) {
  const conversation = db.createConversation("Admission", "direct", null);
  const events: Event[] = [];
  await runTurn({ type: "send", conversationId: conversation.id, mode: "direct", text: "Bonjour", participantIds: [c.id] }, (e) => { events.push(e); onEvent(e); }, signal);
  return { events, messages: db.listMessages(conversation.id) };
}

test("la conversation traverse un cache expiré avec un seul appel, puis persiste sa réponse", async () => {
  registry.markConnectorInferenceSuccess(c);
  const now = Date.now();
  const clock = mock.method(Date, "now", () => now + registry.INFERENCE_HEALTH_TTL_MS + 1000);
  assert.equal(registry.isConnectorOperational(c), false);
  const result = await turn();
  clock.mock.restore();
  assert.equal(sent, 1);
  assert.equal(result.messages.filter((m) => m.role === "assistant" && m.status === "done").length, 1);
  assert.equal(result.events.filter((e) => e.type === "turn.complete").length, 1);
  assert.equal(registry.isConnectorOperational(c), true);
});

test("une invalidation à la diffusion finale refuse le succès de l'ancienne admission", async () => {
  const result = await turn((e) => { if (e.type === "message.chunk.batch") registry.invalidateCodexInference(); });
  assert.equal(sent, 1);
  assert.equal(result.messages.find((m) => m.role === "assistant")?.status, "error");
  assert.equal(result.events.some((e) => e.type === "message.done" && e.status === "done"), false);
  const state = await registry.connectorInfo(c, false);
  assert.equal(state.health?.ok, false);
  assert.equal(state.health?.failed, false);
  assert.equal(breaker.getBreakerState(c.id).consecutiveFailures, 0);
});

test("une invalidation après publication du résultat ne reçoit pas le succès de l'ancien compte", async () => {
  const result = await turn((e) => { if (e.type === "message.done" && e.status === "done") registry.invalidateCodexInference(); });
  assert.equal(result.messages.find((m) => m.role === "assistant")?.status, "done");
  assert.equal((await registry.connectorInfo(c, false)).health?.ok, false);
  assert.equal((await registry.connectorInfo(c, false)).health?.failed, false);
});

test("désactiver à la création du message empêche le départ vers le fournisseur", async () => {
  const result = await turn((e) => { if (e.type === "message.created" && e.message.role === "assistant") registry.setKilled(c.id, true); });
  assert.equal(sent, 0);
  assert.equal(result.messages.find((m) => m.role === "assistant")?.status, "error");
  assert.equal(breaker.getBreakerState(c.id).consecutiveFailures, 0);
});

test("un échec fournisseur réel reste visible et invalide la preuve de santé", async () => {
  mock.method(c, "fetchReply", async function* () { throw new Error("fixture provider failure"); yield { delta: "" }; });
  const result = await turn();
  assert.equal(sent, 1);
  assert.equal(result.messages.find((m) => m.role === "assistant")?.status, "error");
  const state = await registry.connectorInfo(c, false);
  assert.equal(state.health?.failed, true);
  assert.equal(breaker.getBreakerState(c.id).consecutiveFailures, 1);
});

test("un arrêt avec exception conserve à l'écran le dernier fragment non diffusé", async () => {
  const controller = new AbortController();
  mock.method(c, "fetchReply", async function* () {
    yield { delta: "fragment utile" };
    controller.abort();
    controller.signal.throwIfAborted();
  });
  const result = await turn(() => {}, controller.signal);
  const answer = result.messages.find((m) => m.role === "assistant")!;
  const shown = result.events.flatMap((e) => (e.type === "message.chunk" || e.type === "message.chunk.batch") && e.messageId === answer.id ? [e.delta] : []).join("");
  assert.match(answer.content, /^fragment utile/);
  assert.equal(shown, answer.content);
  assert.equal(breaker.getBreakerState(c.id).consecutiveFailures, 0);
});

test("annuler pendant le préflight termine le tour sans enregistrer le message annulé", async () => {
  const controller = new AbortController();
  let entered!: () => void;
  let release!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const blocked = new Promise<void>(resolve => { release = resolve; });
  mock.method(c, "healthCheck", async () => {
    entered(); await blocked;
    return { ok: true, available: true, authenticated: true, detail: "late fixture" };
  });
  const pending = turn(() => {}, controller.signal);
  await started;
  controller.abort();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([pending, new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(new Error("stopped turn did not settle")), 300);
    })]);
    assert.equal(result.messages.length, 0);
    assert.equal(result.events.filter(e => e.type === "turn.complete").length, 1);
    assert.equal(result.events.some(e => e.type === "error"), false);
    release();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(sent, 0);
    assert.equal(result.events.some(e => e.type === "message.created"), false);
  } finally {
    clearTimeout(timeout); release(); await pending;
  }
});

test("une panne de persistance reste visible, termine le tour et permet la reprise", async () => {
  const prepare = db.db.prepare.bind(db.db);
  const fault = mock.method(db.db, "prepare", (sql: string) => {
    if (/INSERT INTO messages/i.test(sql)) throw new Error("fixture: message storage unavailable");
    return prepare(sql);
  });
  let failed;
  try { failed = await turn(); } finally { fault.mock.restore(); }
  assert.equal(sent, 0, "la persistance du message précède tout appel fournisseur");
  assert.equal(failed.messages.length, 0);
  assert.equal(failed.events.filter(e => e.type === "turn.complete").length, 1);
  const errors = failed.events.filter(e => e.type === "error");
  assert.equal(errors.length, 1);
  assert.equal(errors[0].message, "Le tour n'a pas pu aboutir. Réessayez dans un instant.");
  assert.match(errors[0].detail, /message storage unavailable/);
  const resumed = await turn();
  assert.equal(sent, 1);
  assert.equal(resumed.messages.filter(m => m.role === "assistant" && m.status === "done").length, 1);
  assert.equal(resumed.events.filter(e => e.type === "turn.complete").length, 1);
});

test("la demande garde le mode du tour, pour que Relancer le rejoue", async () => {
  const result = await turn();
  const user = result.messages.find((m) => m.role === "user")!;
  assert.equal(user.meta.mode, "direct");
  assert.equal(user.meta.max_rounds, undefined);
});

test("une discussion sans plafond dans la commande enregistre le plafond appliqué", async () => {
  const conversation = db.createConversation("Plafond", "discussion", null);
  await runTurn({ type: "send", conversationId: conversation.id, mode: "discussion", text: "Bonjour", participantIds: [c.id] }, () => {});
  const user = db.listMessages(conversation.id).find((m) => m.role === "user")!;
  assert.equal(user.meta.max_rounds, 3);
});

test("un échec après un flux partiel donne le texte d'erreur final dans message.done", async () => {
  mock.method(c, "fetchReply", async function* () {
    yield { delta: "Début de réponse" };
    await new Promise((r) => setTimeout(r, 80));
    throw new Error("fixture provider failure");
  });
  const result = await turn();
  const saved = result.messages.find((m) => m.role === "assistant")!;
  assert.equal(saved.status, "error");
  const done = result.events.find((e) => e.type === "message.done" && e.messageId === saved.id);
  assert.ok(done && done.type === "message.done");
  // Le flux partiel déjà affiché est remplacé par ce que la base garde.
  assert.equal(done.content, saved.content);
  assert.equal(saved.content.includes("Début de réponse"), false);
});
