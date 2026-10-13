// Spec 006 — adapter `ask_human` : gate ask_human.enabled, bornes, quota,
// retour immédiat { question_id, status: "asked" }, audit, livraison injectée.

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-ask-human-adapter-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");

const db = await import("../../../db.ts");
const store = await import("../../../questions/store.ts");
const approvals = await import("../../../telegram/approvals.ts");
const { AskHumanAdapter } = await import("./ask_human.ts");

after(() => {
  store._resetQuestionsRuntimeForTest();
  try { db.db.close(); } catch { /* ignore */ }
  rmSync(TMP, { recursive: true, force: true });
});

let delivered: string[] = [];
const adapter = new AskHumanAdapter();

beforeEach(() => {
  delivered = [];
  store._resetQuestionsRuntimeForTest();
  store.configureQuestionsRuntime({ deliver: async (q) => { delivered.push(q.id); return true; } });
  db.setSetting("ask_human.enabled", "true");
});

function auditCount(kind: string, needle: string): number {
  return (db.db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE kind = ? AND payload_json LIKE ?")
    .get(kind, `%${needle}%`) as { n: number }).n;
}

describe("AskHumanAdapter", () => {
  it("déclare un seul outil, sans scope, et suit le réglage ask_human.enabled", async () => {
    assert.equal(adapter.id, "ask_human");
    assert.deepEqual(adapter.listTools().map((t) => [t.name, t.requiredScopes]), [["ask_human", []]]);
    assert.match(adapter.listTools()[0]!.description, /700/);
    assert.equal(adapter.isConnected(), true);
    assert.deepEqual(await adapter.connect(), { ok: true });

    db.setSetting("ask_human.enabled", "false");
    assert.equal(adapter.isConnected(), false);
    const off = await adapter.connect();
    assert.equal(off.ok, false);
    assert.match(off.error ?? "", /ask_human désactivé/);
    const refused = await adapter.call("ask_human", { conversation_id: "x", question: "q" });
    assert.equal(refused.ok, false);
    assert.match(refused.error ?? "", /ask_human désactivé/);
    assert.deepEqual(delivered, []);
  });

  it("refuse un outil inconnu, une conversation absente ou inconnue, une question hors bornes", async () => {
    assert.match((await adapter.call("ask_human.other", {})).error ?? "", /unknown tool/);
    assert.equal((await adapter.call("ask_human", { question: "q" })).error, "conversation_id requis");
    assert.equal((await adapter.call("ask_human", { conversation_id: "nope", question: "q" })).error, "conversation inconnue");
    const conv = db.createConversation("c", "direct", null);
    const tooLong = await adapter.call("ask_human", { conversation_id: conv.id, question: "a".repeat(701) });
    assert.match(tooLong.error ?? "", /700/);
    const tooMany = await adapter.call("ask_human", {
      conversation_id: conv.id, question: "q", options: ["1", "2", "3", "4", "5", "6", "7"],
    });
    assert.match(tooMany.error ?? "", /options/);
    assert.deepEqual(delivered, []);
    assert.deepEqual(store.listQuestions({ conversationId: conv.id }), []);
  });

  it("pose la question : retour immédiat, approval kind question, audit, livraison", async () => {
    const conv = db.createConversation("c", "direct", null);
    const r = await adapter.call("ask_human", {
      conversation_id: conv.id,
      question: "Quel nom de domaine ?",
      options: ["myboby.org", "boby.ai"],
    });
    assert.equal(r.ok, true);
    const data = r.data as { question_id: string; status: string };
    assert.equal(data.status, "asked");
    assert.match(data.question_id, /^q[A-Za-z0-9_-]{8}$/);
    const a = approvals.getApproval(data.question_id)!;
    assert.equal(a.kind, "question");
    assert.equal(a.ref_id, conv.id);
    assert.equal(a.status, "pending");
    assert.deepEqual(a.payload, {
      conversation_id: conv.id,
      question: "Quel nom de domaine ?",
      options: ["myboby.org", "boby.ai"],
    });
    assert.deepEqual(delivered, [data.question_id]);
    assert.equal(auditCount("question.asked", data.question_id), 1);
  });

  it("quota : la 4e question ouverte d'une conversation est refusée à l'agent", async () => {
    const conv = db.createConversation("c", "direct", null);
    for (let i = 0; i < 3; i++) {
      assert.equal((await adapter.call("ask_human", { conversation_id: conv.id, question: `q${i}` })).ok, true);
    }
    const fourth = await adapter.call("ask_human", { conversation_id: conv.id, question: "q3" });
    assert.deepEqual(fourth, { ok: false, error: "réponds d'abord aux questions ouvertes" });
    assert.equal(delivered.length, 3);
    assert.equal(auditCount("question.refused_quota", conv.id), 1);
  });

  it("une livraison en échec n'empêche pas la question d'exister", async () => {
    store.configureQuestionsRuntime({ deliver: async () => false });
    const conv = db.createConversation("c", "direct", null);
    const r = await adapter.call("ask_human", { conversation_id: conv.id, question: "sans telegram" });
    assert.equal(r.ok, true);
    assert.equal(store.listQuestions({ status: "pending", conversationId: conv.id }).length, 1);
  });
});
