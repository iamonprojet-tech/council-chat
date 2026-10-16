import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { mock } from "node:test";

const scratch = mkdtempSync(join(tmpdir(), "boby-debate-availability-"));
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
type Request = import("../../src/server/connectors/types.ts").AskRequest;
const agents = ["claude", "codex", "gemini"].map(id => registry.getConnector(id)!);
let calls: { id: string; prompt: string; history: Request["history"] }[] = [];

test.beforeEach(() => {
  registry._resetInferenceHealthForTest();
  breaker._resetAllForTest();
  calls = [];
  for (const c of agents) {
    registry.setKilled(c.id, false);
    mock.method(c, "healthCheck", async () => ({ ok: true, available: true, authenticated: true, detail: "fixture locale" }));
    mock.method(c, "sendMessage", async (request: Request) => {
      calls.push({ id: c.id, prompt: request.prompt, history: request.history });
      return { connectorId: c.id, internal: null };
    });
    mock.method(c, "fetchReply", async function* () { yield { delta: `Avis utile de ${c.id}.` }; });
  }
  for (const key of ["boby_context.enabled", "memory_v2.enabled", "answer.search_grounding.enabled", "agency.enabled", "council.fast_pool.enabled"]) db.setSetting(key, "false");
});
test.afterEach(() => mock.restoreAll());
test.after(() => { db.db.close(); rmSync(scratch, { recursive: true, force: true }); });

async function turn(ids = ["claude", "codex"]) {
  const conversation = db.createConversation("Débat", "debate", null);
  const events: Event[] = [];
  await runTurn({ type: "send", conversationId: conversation.id, mode: "debate", text: "Comparer les devis", participantIds: ids }, e => events.push(e));
  return events;
}

test("une IA indisponible sur deux : repli proposé avant le premier appel", async () => {
  mock.method(agents[1], "healthCheck", async () => ({ ok: false, available: false, authenticated: false, detail: "indisponible" }));
  const events = await turn();
  assert.equal(calls.length, 0, "aucune dépense fournisseur");
  assert.equal(events.some(e => e.type === "round.start"), false);
  assert.ok(events.some(e => e.type === "error" && /Chacun répond/.test(e.message)));
  assert.equal(events.filter(e => e.type === "turn.complete").length, 1);
  assert.equal((await registry.connectorInfo(agents[1], false)).request_ready, false);
});

for (const kind of ["échec", "vide"] as const) test(`premier tour ${kind} : aucune critique ni synthèse sans deux avis`, async () => {
  mock.method(agents[1], "fetchReply", async function* () {
    if (kind === "échec") throw new Error("fixture hors ligne");
    yield { delta: " " };
  });
  const events = await turn();
  assert.equal(calls.length, 2, "seuls les deux avis initiaux sont demandés");
  assert.deepEqual(events.filter(e => e.type === "round.start").map(e => e.round), [1]);
  assert.ok(events.some(e => e.type === "error" && /Chacun répond/.test(e.message)));
});

test("trois IA dont un échec : seules les deux réponses reçues participent à la suite", async () => {
  mock.method(agents[2], "fetchReply", async function* () { throw new Error("fixture hors ligne"); yield { delta: "" }; });
  const events = await turn(["claude", "codex", "gemini"]);
  assert.equal(calls.filter(c => c.id === "gemini").length, 1);
  assert.equal(calls.length, 6);
  const critiques = calls.filter(c => c.prompt.startsWith("Critique"));
  assert.equal(critiques.length, 2);
  for (const c of critiques) assert.ok(c.history?.some(m => m.role === "assistant" && m.content.startsWith("Avis utile de") && !m.content.includes(c.id)));
  assert.deepEqual(events.filter(e => e.type === "round.start").map(e => e.totalAgents), [3, 2, 1]);
});

test("une sélection dupliquée ou réduite au sous-pool ne devient pas un faux débat", async () => {
  await turn(["claude", "claude"]);
  assert.equal(calls.length, 0);
  db.setSetting("council.fast_pool.enabled", "true");
  db.setSetting("council.fast_pool.members", "claude");
  await turn();
  assert.equal(calls.length, 0);
});
