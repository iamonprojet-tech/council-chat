// Spec 006 — modèle des questions à l'humain : bornes, quota, réponse atomique,
// message posé dans la conversation d'origine, relance optionnelle, expiration.
// Aucun réseau, aucun spawn : diffusion WS, relance et livraison sont des fakes.

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import type { ServerEvent } from "../protocol.ts";

const TMP = mkdtempSync(join(tmpdir(), "boby-questions-store-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");

const db = await import("../db.ts");
const store = await import("./store.ts");
const approvals = await import("../telegram/approvals.ts");
const triggers = await import("../push/triggers.ts");
const registry = await import("../mcp/gateway/tools_registry.ts");

after(() => {
  store._resetQuestionsRuntimeForTest();
  try { db.db.close(); } catch { /* ignore */ }
  rmSync(TMP, { recursive: true, force: true });
});

let emitted: ServerEvent[] = [];
let pushed: string[] = [];
let resumeCalls: Array<{ conversationId: string; text: string; meta: Record<string, unknown> }> = [];

beforeEach(() => {
  emitted = [];
  pushed = [];
  resumeCalls = [];
  store._resetQuestionsRuntimeForTest();
  store.configureQuestionsRuntime({ emit: (e) => { emitted.push(e); } });
  triggers._resetTriggersForTest();
  triggers._setSenderForTest((p) => { pushed.push(p.tag ?? ""); });
  triggers.setPushTriggersEnabled(true);
  if (db.listPushSubscriptions().length === 0) {
    db.insertPushSubscription({ endpoint: "https://push.example.test/q", p256dh: "k", auth: "a", user_agent: "node:test" });
  }
  db.setSetting("ask_human.auto_resume", "false");
});

function conv(): string {
  return db.createConversation("Fil de test", "direct", null).id;
}

function auditCount(kind: string, needle: string): number {
  return (db.db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE kind = ? AND payload_json LIKE ?")
    .get(kind, `%${needle}%`) as { n: number }).n;
}

describe("validateQuestionInput", () => {
  it("borne la question à 700 caractères et les options à 6 × 80", () => {
    assert.equal(store.validateQuestionInput({ question: "" }).ok, false);
    assert.equal(store.validateQuestionInput({ question: "   " }).ok, false);
    assert.equal(store.validateQuestionInput({ question: 42 }).ok, false);
    assert.equal(store.validateQuestionInput({ question: "a".repeat(701) }).ok, false);
    const max = store.validateQuestionInput({ question: ` ${"a".repeat(700)} ` });
    assert.equal(max.ok, true);
    assert.equal(max.ok && max.question.length, 700);

    assert.equal(store.validateQuestionInput({ question: "q", options: "non" }).ok, false);
    assert.equal(store.validateQuestionInput({ question: "q", options: ["a", "b", "c", "d", "e", "f", "g"] }).ok, false);
    assert.equal(store.validateQuestionInput({ question: "q", options: ["a", ""] }).ok, false);
    assert.equal(store.validateQuestionInput({ question: "q", options: ["a", 3] }).ok, false);
    assert.equal(store.validateQuestionInput({ question: "q", options: ["b".repeat(81)] }).ok, false);
    const ok = store.validateQuestionInput({ question: "q", options: [" sobre ", "b".repeat(80)] });
    assert.deepEqual(ok, { ok: true, question: "q", options: ["sobre", "b".repeat(80)] });
    assert.deepEqual(store.validateQuestionInput({ question: "q", options: null }), { ok: true, question: "q", options: [] });
  });
});

describe("askQuestion", () => {
  it("refuse une conversation absente ou inconnue sans rien écrire", () => {
    assert.deepEqual(store.askQuestion({ conversationId: 7, question: "q" }), {
      ok: false, code: "invalid", error: "conversation_id requis",
    });
    const unknown = store.askQuestion({ conversationId: "conv-inexistante", question: "q" });
    assert.equal(unknown.ok, false);
    assert.equal(!unknown.ok && unknown.code, "conversation_unknown");
    const invalid = store.askQuestion({ conversationId: conv(), question: "" });
    assert.equal(!invalid.ok && invalid.code, "invalid");
    assert.deepEqual(store.listQuestions({ status: "pending" }), []);
  });

  it("crée une approval kind question, pousse question-<id> et audite question.asked", () => {
    const c = conv();
    const r = store.askQuestion({ conversationId: c, question: " Quel ton ? ", options: ["sobre", "punchy"] });
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.match(r.question.id, /^q[A-Za-z0-9_-]{8}$/);
    assert.equal(r.question.conversation_id, c);
    assert.equal(r.question.question, "Quel ton ?");
    assert.deepEqual(r.question.options, ["sobre", "punchy"]);
    assert.equal(r.question.status, "pending");
    assert.equal(r.question.answer, null);
    const a = approvals.getApproval(r.question.id)!;
    assert.equal(a.kind, "question");
    assert.equal(a.ref_id, c);
    assert.equal(a.subject, "Quel ton ?");
    assert.deepEqual(a.payload, { conversation_id: c, question: "Quel ton ?", options: ["sobre", "punchy"] });
    assert.deepEqual(pushed, [`question-${r.question.id}`]);
    assert.equal(auditCount("question.asked", r.question.id), 1);
    assert.deepEqual(store.getQuestion(r.question.id), r.question);
  });

  it("quota : la 4e question ouverte est refusée, audit question.refused_quota ; répondre libère", () => {
    const c = conv();
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const r = store.askQuestion({ conversationId: c, question: `q${i}` });
      assert.equal(r.ok, true, `question ${i} acceptée`);
      if (r.ok) ids.push(r.question.id);
    }
    const fourth = store.askQuestion({ conversationId: c, question: "q3" });
    assert.deepEqual(fourth, { ok: false, code: "quota", error: "réponds d'abord aux questions ouvertes" });
    assert.equal(auditCount("question.refused_quota", c), 1);
    assert.equal(store.countOpenQuestions(c), 3);
    // Une autre conversation n'est pas pénalisée.
    assert.equal(store.askQuestion({ conversationId: conv(), question: "ailleurs" }).ok, true);

    assert.equal(store.answerQuestion(ids[0]!, "ok", { actor: "cockpit" }).ok, true);
    assert.equal(store.countOpenQuestions(c), 2);
    assert.equal(store.askQuestion({ conversationId: c, question: "q4" }).ok, true);
  });
});

describe("answerQuestion (auto_resume OFF)", () => {
  it("pose un message user avec meta.question_id, le diffuse, audite ; 2e réponse refusée", () => {
    const c = conv();
    const asked = store.askQuestion({ conversationId: c, question: "Couleur du bouton ?" });
    assert.equal(asked.ok, true);
    if (!asked.ok) return;
    const id = asked.question.id;

    const r = store.answerQuestion(id, "  bleu nuit ", { actor: "telegram:42" });
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.equal(r.resumed, false);
    assert.ok(r.message);
    assert.equal(r.message!.conversation_id, c);
    assert.equal(r.message!.role, "user");
    assert.equal(r.message!.author_id, "user");
    assert.equal(r.message!.content, "Réponse à la question « Couleur du bouton ? » : bleu nuit");
    assert.deepEqual(r.message!.meta, { question_id: id });
    assert.equal(r.question.status, "answered");
    assert.equal(r.question.answer, "bleu nuit");
    assert.equal(r.question.answered_by, "telegram:42");
    assert.ok(r.question.answered_at);

    const stored = db.listMessages(c);
    assert.equal(stored.length, 1);
    assert.deepEqual(stored[0]!.meta, { question_id: id });
    assert.deepEqual(emitted.map((e) => e.type), ["message.created"]);
    assert.equal(auditCount("question.answered", id), 1);

    const again = store.answerQuestion(id, "rouge", { actor: "cockpit" });
    assert.deepEqual(again, { ok: false, code: "closed", error: "question déjà close (answered)" });
    assert.equal(db.listMessages(c).length, 1, "un seul message par question");
    assert.equal(store.getQuestion(id)?.answer, "bleu nuit");
  });

  it("404 inconnue, 400 réponse vide ou trop longue (question toujours ouverte)", () => {
    assert.deepEqual(store.answerQuestion("inconnue", "x", { actor: "cockpit" }), {
      ok: false, code: "not_found", error: "question introuvable",
    });
    const c = conv();
    const asked = store.askQuestion({ conversationId: c, question: "q" });
    if (!asked.ok) return assert.fail("question attendue");
    for (const bad of ["", "   ", 12, "x".repeat(2001)]) {
      const r = store.answerQuestion(asked.question.id, bad, { actor: "cockpit" });
      assert.equal(r.ok, false);
      assert.equal(!r.ok && r.code, "invalid_answer");
    }
    assert.equal(store.getQuestion(asked.question.id)?.status, "pending");
    assert.equal(db.listMessages(c).length, 0);
    const max = store.answerQuestion(asked.question.id, "y".repeat(2000), { actor: "cockpit" });
    assert.equal(max.ok, true);
  });

  it("course perdue : la question se ferme entre la lecture et l'écriture → refus sans message", () => {
    const c = conv();
    const asked = store.askQuestion({ conversationId: c, question: "q" });
    if (!asked.ok) return assert.fail("question attendue");
    // Reproduit sans timer un autre canal qui clôt la ligne juste avant notre
    // UPDATE : la transition conditionnelle ne touche aucune ligne.
    db.db.exec(`
      CREATE TRIGGER coverage_question_race
      BEFORE UPDATE ON approvals
      WHEN NEW.status = 'answered' AND OLD.id = '${asked.question.id}'
      BEGIN SELECT RAISE(IGNORE); END;
    `);
    try {
      const r = store.answerQuestion(asked.question.id, "rep", { actor: "cockpit" });
      assert.deepEqual(r, { ok: false, code: "closed", error: "question déjà close" });
    } finally {
      db.db.exec("DROP TRIGGER coverage_question_race");
    }
    assert.equal(db.listMessages(c).length, 0);
    assert.equal(store.getQuestion(asked.question.id)?.status, "pending");
  });

  it("une question expirée ne peut plus être répondue", () => {
    const c = conv();
    const asked = store.askQuestion({ conversationId: c, question: "q" });
    if (!asked.ok) return assert.fail("question attendue");
    const createdMs = Date.parse(asked.question.created_at);
    assert.deepEqual(store.expireOldQuestions(createdMs + 71 * 3600 * 1000), []);
    // Les questions ouvertes des tests précédents, plus vieilles, expirent aussi.
    assert.ok(store.expireOldQuestions(createdMs + store.QUESTION_TTL_MS + 1000).includes(asked.question.id));
    assert.equal(auditCount("question.expired", asked.question.id), 1);
    assert.equal(store.getQuestion(asked.question.id)?.status, "expired");
    const r = store.answerQuestion(asked.question.id, "trop tard", { actor: "cockpit" });
    assert.deepEqual(r, { ok: false, code: "closed", error: "question déjà close (expired)" });
    assert.deepEqual(store.listQuestions({ status: "expired", conversationId: c }).map((q) => q.id), [asked.question.id]);
  });
});

describe("answerQuestion (auto_resume ON)", () => {
  beforeEach(() => {
    store.setAutoResumeEnabled(true);
    assert.equal(store.isAutoResumeEnabled(), true);
  });

  it("relance le tour, qui pose lui-même le message : aucun doublon après le tour", async () => {
    const c = conv();
    let settle: () => void = () => {};
    store.configureQuestionsRuntime({
      startTurn: (input) => {
        resumeCalls.push(input);
        return new Promise<void>((resolve) => {
          settle = () => {
            db.insertMessage({ conversation_id: input.conversationId, role: "user", author_id: "user", author_name: "Vous", content: input.text, meta: input.meta });
            resolve();
          };
        });
      },
    });
    const asked = store.askQuestion({ conversationId: c, question: "Quel framework ?" });
    if (!asked.ok) return assert.fail("question attendue");
    const r = store.answerQuestion(asked.question.id, "Fastify", { actor: "cockpit" });
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.equal(r.resumed, true);
    assert.equal(r.message, null, "le tour pose le message, pas le store");
    assert.equal(db.listMessages(c).length, 0, "rien posé avant le tour");
    assert.deepEqual(resumeCalls, [{
      conversationId: c,
      text: "Réponse à la question « Quel framework ? » : Fastify",
      meta: { question_id: asked.question.id },
    }]);
    settle();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(db.listMessages(c).length, 1, "un seul message après le tour");
    assert.equal(auditCount("question.resume_fallback", asked.question.id), 0);
    assert.match(
      (db.db.prepare("SELECT payload_json FROM audit_events WHERE kind='question.answered' AND payload_json LIKE ? ")
        .get(`%${asked.question.id}%`) as { payload_json: string }).payload_json,
      /"resumed":true/,
    );
  });

  it("retombe sur « message posé » quand le tour ne peut pas démarrer", () => {
    const c = conv();
    store.configureQuestionsRuntime({ startTurn: () => null });
    const asked = store.askQuestion({ conversationId: c, question: "q" });
    if (!asked.ok) return assert.fail("question attendue");
    const r = store.answerQuestion(asked.question.id, "rep", { actor: "cockpit" });
    assert.equal(r.ok && r.resumed, false);
    assert.ok(r.ok && r.message);
    assert.equal(db.listMessages(c).length, 1);
    assert.deepEqual(emitted.map((e) => e.type), ["message.created"]);
  });

  it("un tour qui rejette ne fait pas tomber le processus : la réponse reste enregistrée", async () => {
    const c = conv();
    store.configureQuestionsRuntime({ startTurn: () => Promise.reject(new Error("tour cassé")) });
    const asked = store.askQuestion({ conversationId: c, question: "q" });
    if (!asked.ok) return assert.fail("question attendue");
    const r = store.answerQuestion(asked.question.id, "rep", { actor: "cockpit" });
    assert.equal(r.ok && r.resumed, true);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(store.getQuestion(asked.question.id)?.status, "answered");
  });

  it("pose la réponse après coup si le tour s'achève sans l'avoir écrite", async () => {
    const c = conv();
    store.configureQuestionsRuntime({ startTurn: () => Promise.resolve() });
    const asked = store.askQuestion({ conversationId: c, question: "q" });
    if (!asked.ok) return assert.fail("question attendue");
    const r = store.answerQuestion(asked.question.id, "rep", { actor: "cockpit" });
    assert.equal(r.ok && r.resumed, true);
    await new Promise((resolve) => setImmediate(resolve));
    const msgs = db.listMessages(c);
    assert.equal(msgs.length, 1);
    assert.deepEqual(msgs[0]!.meta, { question_id: asked.question.id });
    assert.deepEqual(emitted.map((e) => e.type), ["message.created"]);
    assert.equal(auditCount("question.resume_fallback", asked.question.id), 1);
  });
});

describe("lecture et réglages", () => {
  it("listQuestions filtre par statut et conversation, getQuestion ignore les autres kinds", () => {
    const c1 = conv();
    const c2 = conv();
    const a = store.askQuestion({ conversationId: c1, question: "a" });
    const b = store.askQuestion({ conversationId: c2, question: "b" });
    if (!a.ok || !b.ok) return assert.fail("questions attendues");
    store.answerQuestion(b.question.id, "ok", { actor: "cockpit" });
    assert.deepEqual(store.listQuestions({ status: "pending", conversationId: c1 }).map((q) => q.id), [a.question.id]);
    assert.deepEqual(store.listQuestions({ status: "pending", conversationId: c2 }), []);
    assert.deepEqual(store.listQuestions({ conversationId: c2 }).map((q) => q.status), ["answered"]);
    assert.ok(store.listQuestions({ status: "pending" }).some((q) => q.id === a.question.id));
    const plan = approvals.createApproval({ kind: "plan", subject: "pas une question" });
    assert.equal(store.getQuestion(plan.id), null);
    assert.equal(store.getQuestion("absente"), null);
    assert.equal(store.listQuestions({ limit: 1 }).length, 1);
  });

  it("findQuestionByTelegramMessage retrouve la question par (chat, message)", () => {
    const asked = store.askQuestion({ conversationId: conv(), question: "tg" });
    if (!asked.ok) return assert.fail("question attendue");
    assert.equal(store.findQuestionByTelegramMessage(111, 5), null);
    approvals.attachTelegramMessage(asked.question.id, 111, 5);
    assert.equal(store.findQuestionByTelegramMessage(111, 5)?.id, asked.question.id);
    assert.equal(store.findQuestionByTelegramMessage(111, 6), null);
  });

  it("ask_human.enabled : OFF par défaut, le registry suit le réglage", () => {
    registry.upsertEntry({ tool_id: store.ASK_HUMAN_TOOL_ID, server_id: "ask_human", description: "d", install_status: "pending" });
    assert.equal(store.isAskHumanEnabled(), false);
    store.setAskHumanEnabled(true);
    assert.equal(store.isAskHumanEnabled(), true);
    assert.equal(registry.getEntry(store.ASK_HUMAN_TOOL_ID)?.install_status, "ready");
    store.setAskHumanEnabled(false);
    assert.equal(store.isAskHumanEnabled(), false);
    assert.equal(registry.getEntry(store.ASK_HUMAN_TOOL_ID)?.install_status, "pending");
    assert.equal(auditCount("ask_human.enabled", "enabled"), 2);
    db.setSetting("ask_human.enabled", "1");
    assert.equal(store.isAskHumanEnabled(), true);
  });

  it("ask_human.auto_resume : OFF par défaut", () => {
    db.setSetting("ask_human.auto_resume", "");
    assert.equal(store.isAutoResumeEnabled(), false);
    store.setAutoResumeEnabled(true);
    assert.equal(store.isAutoResumeEnabled(), true);
    store.setAutoResumeEnabled(false);
    assert.equal(store.isAutoResumeEnabled(), false);
  });

  it("deliverQuestion délègue à la livraison injectée (défaut : rien ne part)", async () => {
    const asked = store.askQuestion({ conversationId: conv(), question: "d" });
    if (!asked.ok) return assert.fail("question attendue");
    assert.equal(await store.deliverQuestion(asked.question), false);
    const seen: string[] = [];
    store.configureQuestionsRuntime({ deliver: async (q) => { seen.push(q.id); return true; } });
    assert.equal(await store.deliverQuestion(asked.question), true);
    assert.deepEqual(seen, [asked.question.id]);
  });
});
