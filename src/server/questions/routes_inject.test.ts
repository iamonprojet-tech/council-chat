// Spec 006 — routes cockpit /api/questions : liste, réponse (200/400/404/409),
// réglages, auth session obligatoire.

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-questions-routes-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");

const { buildApp, SESSION_TTL, SESSION_COOKIE } = await import("../app.ts");
const { createAuthSession, createConversation, db, insertMessage, listMessages, setSetting } = await import("../db.ts");
const store = await import("./store.ts");
const registry = await import("../mcp/gateway/tools_registry.ts");

let app: Awaited<ReturnType<typeof buildApp>>["app"];
let cookie: string;

before(async () => {
  const built = await buildApp({ port: 9983 });
  app = built.app;
  await app.ready();
  cookie = `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}`;
  setSetting("ask_human.auto_resume", "false");
});
after(async () => {
  await app.close();
  rmSync(TMP, { recursive: true, force: true });
});

function call(method: "GET" | "POST", url: string, payload?: Record<string, unknown>) {
  return app.inject({
    method,
    url,
    headers: payload ? { cookie, "content-type": "application/json" } : { cookie },
    payload,
  });
}

function ask(conversationId: string, question = "Quel ton ?"): string {
  const r = store.askQuestion({ conversationId, question, options: ["sobre", "punchy"] });
  if (!r.ok) throw new Error(r.error);
  return r.question.id;
}

function auditCount(kind: string, needle: string): number {
  return (db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE kind = ? AND payload_json LIKE ?")
    .get(kind, `%${needle}%`) as { n: number }).n;
}

describe("GET /api/questions", () => {
  it("401 sans session ; liste filtrée par statut et conversation ; 400 statut inconnu", async () => {
    assert.equal((await app.inject({ method: "GET", url: "/api/questions" })).statusCode, 401);
    const conv = createConversation("c", "direct", null);
    const other = createConversation("o", "direct", null);
    const id = ask(conv.id);
    ask(other.id);
    const res = await call("GET", `/api/questions?status=pending&conversation_id=${conv.id}`);
    assert.equal(res.statusCode, 200);
    const body = res.json() as { ok: boolean; questions: Array<{ id: string; question: string; options: string[]; status: string }> };
    assert.equal(body.ok, true);
    assert.deepEqual(body.questions.map((q) => [q.id, q.question, q.options, q.status]), [[id, "Quel ton ?", ["sobre", "punchy"], "pending"]]);
    assert.ok((await call("GET", "/api/questions?status=pending")).json().questions.length >= 2);
    assert.equal((await call("GET", "/api/questions?status=bidon")).statusCode, 400);
    assert.equal((await call("GET", "/api/questions?limit=abc")).statusCode, 400);
    assert.equal((await call("GET", "/api/questions?limit=1")).json().questions.length, 1);
  });
});

describe("POST /api/questions/:id/answer", () => {
  it("200 : écrit le message dans la bonne conversation avec meta.question_id ; 409 ensuite", async () => {
    const conv = createConversation("c", "direct", null);
    const other = createConversation("o", "direct", null);
    const id = ask(conv.id, "Couleur ?");
    const res = await call("POST", `/api/questions/${id}/answer`, { answer: "bleu" });
    assert.equal(res.statusCode, 200, res.body);
    const body = res.json();
    assert.equal(body.ok, true);
    assert.equal(body.resumed, false);
    assert.equal(body.question.status, "answered");
    assert.equal(body.question.answer, "bleu");
    assert.equal(body.question.answered_by, "cockpit");
    assert.equal(body.message.conversation_id, conv.id);
    assert.deepEqual(body.message.meta, { question_id: id });

    const msgs = listMessages(conv.id);
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0]!.role, "user");
    assert.equal(msgs[0]!.content, "Réponse à la question « Couleur ? » : bleu");
    assert.deepEqual(msgs[0]!.meta, { question_id: id });
    assert.equal(listMessages(other.id).length, 0, "aucune fuite vers une autre conversation");
    const shown = await call("GET", `/api/conversations/${conv.id}`);
    assert.equal(shown.json().messages[0].meta.question_id, id);

    const again = await call("POST", `/api/questions/${id}/answer`, { answer: "rouge" });
    assert.equal(again.statusCode, 409);
    assert.match(again.json().error, /déjà close/);
    assert.equal(listMessages(conv.id).length, 1);
  });

  it("404 inconnue, 400 réponse absente ou trop longue, 401 anonyme", async () => {
    assert.equal((await call("POST", "/api/questions/inconnue/answer", { answer: "x" })).statusCode, 404);
    const conv = createConversation("c", "direct", null);
    const id = ask(conv.id);
    assert.equal((await call("POST", `/api/questions/${id}/answer`, {})).statusCode, 400);
    assert.equal((await call("POST", `/api/questions/${id}/answer`, { answer: "x".repeat(2001) })).statusCode, 400);
    assert.equal((await app.inject({
      method: "POST", url: `/api/questions/${id}/answer`,
      headers: { "content-type": "application/json" }, payload: { answer: "x" },
    })).statusCode, 401);
    assert.equal(store.getQuestion(id)?.status, "pending");
    assert.equal(listMessages(conv.id).length, 0);
  });
});

describe("POST /api/questions/:id/answer avec ask_human.auto_resume", () => {
  it("relance un tour avec les IA du fil (connecteur mock, hors réseau) : un seul message user porte meta.question_id", async () => {
    setSetting("ask_human.auto_resume", "true");
    try {
      const conv = createConversation("relance", "direct", null);
      insertMessage({ conversation_id: conv.id, role: "user", author_id: "user", author_name: "Vous", content: "Fais la landing" });
      insertMessage({ conversation_id: conv.id, role: "assistant", author_id: "mock", author_name: "Mock", content: "[Mock] Quel ton ?" });
      const id = ask(conv.id, "Quel ton ?");

      const res = await call("POST", `/api/questions/${id}/answer`, { answer: "sobre" });
      assert.equal(res.statusCode, 200, res.body);
      const body = res.json();
      assert.equal(body.resumed, true, "le tour est relancé");
      assert.equal(body.message, null, "le tour pose lui-même le message");
      assert.equal(body.question.status, "answered");

      // Le mock streame sa réponse en quelques dizaines de ms : on attend la fin du tour.
      const deadline = Date.now() + 15_000;
      let msgs = listMessages(conv.id);
      while (Date.now() < deadline) {
        msgs = listMessages(conv.id);
        const reply = msgs.filter((m) => m.role === "assistant" && m.author_id === "mock");
        if (reply.length === 2 && reply[1]!.status === "done") break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
      msgs = listMessages(conv.id);
      const posted = msgs.filter((m) => m.meta.question_id === id);
      assert.equal(posted.length, 1, "un seul message par question, posé par le tour");
      assert.equal(posted[0]!.role, "user");
      assert.equal(posted[0]!.content, "Réponse à la question « Quel ton ? » : sobre");
      const replies = msgs.filter((m) => m.role === "assistant" && m.author_id === "mock");
      assert.equal(replies.length, 2, "le mock a répondu au tour relancé");
      assert.equal(replies[1]!.status, "done");
      assert.ok(msgs.indexOf(posted[0]!) < msgs.indexOf(replies[1]!), "la réponse de Bibi précède celle de l'IA");
    } finally {
      setSetting("ask_human.auto_resume", "false");
    }
  });

  it("fil agentique (auteur « agent ») : le tour relancé reprend les participants enregistrés par le tour d'origine", async () => {
    setSetting("ask_human.auto_resume", "true");
    try {
      const conv = createConversation("agent", "agentique", null);
      // Ce que runTurn a laissé : le message utilisateur porte les participants du
      // tour, l'agent répond sous l'auteur « agent » (pas un connecteur).
      insertMessage({
        conversation_id: conv.id, role: "user", author_id: "user", author_name: "Vous", content: "Range le dépôt",
        meta: { participant_ids: ["mock"], judge_id: "mock" },
      });
      insertMessage({ conversation_id: conv.id, role: "assistant", author_id: "agent", author_name: "Agent (mock)", content: "Quel dossier ?" });
      const id = ask(conv.id, "Quel dossier ?");

      const res = await call("POST", `/api/questions/${id}/answer`, { answer: "docs/" });
      assert.equal(res.statusCode, 200, res.body);
      assert.equal(res.json().resumed, true, "le tour agentique est relancé : pas de repli « message posé »");
      assert.equal(res.json().message, null);

      // La boucle agentique est OFF dans cette base : le tour pose le message puis
      // s'arrête sur sa gate. Aucun réseau, aucun spawn.
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline && !listMessages(conv.id).some((m) => m.meta.question_id === id)) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
      const posted = listMessages(conv.id).filter((m) => m.meta.question_id === id);
      assert.equal(posted.length, 1, "un seul message par question, posé par le tour");
      assert.equal(posted[0]!.role, "user");
      assert.deepEqual(posted[0]!.meta, { question_id: id, participant_ids: ["mock"], judge_id: "mock", mode: "agentique" },
        "le tour relancé enregistre à son tour ses participants");
      assert.equal(auditCount("question.resume_fallback", id), 0);
    } finally {
      setSetting("ask_human.auto_resume", "false");
    }
  });

  it("sans IA dans le fil, le message est posé directement (resumed=false)", async () => {
    setSetting("ask_human.auto_resume", "true");
    try {
      const conv = createConversation("vide", "direct", null);
      const id = ask(conv.id);
      const res = await call("POST", `/api/questions/${id}/answer`, { answer: "punchy" });
      assert.equal(res.statusCode, 200);
      assert.equal(res.json().resumed, false);
      assert.deepEqual(listMessages(conv.id).map((m) => m.meta), [{ question_id: id }]);
    } finally {
      setSetting("ask_human.auto_resume", "false");
    }
  });
});

describe("/api/questions/settings", () => {
  it("défaut OFF/OFF ; POST bascule et synchronise le registry ; 400 corps invalide", async () => {
    const initial = await call("GET", "/api/questions/settings");
    assert.deepEqual(initial.json(), { ok: true, enabled: false, auto_resume: false });
    assert.equal(registry.getEntry("ask_human")?.install_status, "pending", "bootstrap : outil non exposé tant que OFF");

    const on = await call("POST", "/api/questions/settings", { enabled: true, auto_resume: true });
    assert.deepEqual(on.json(), { ok: true, enabled: true, auto_resume: true });
    assert.equal(registry.getEntry("ask_human")?.install_status, "ready");

    const off = await call("POST", "/api/questions/settings", { enabled: false });
    assert.deepEqual(off.json(), { ok: true, enabled: false, auto_resume: true });
    assert.equal(registry.getEntry("ask_human")?.install_status, "pending");
    await call("POST", "/api/questions/settings", { auto_resume: false });
    assert.deepEqual((await call("GET", "/api/questions/settings")).json(), { ok: true, enabled: false, auto_resume: false });

    assert.equal((await call("POST", "/api/questions/settings", {})).statusCode, 400);
    assert.equal((await call("POST", "/api/questions/settings", { enabled: "oui" })).statusCode, 400);
    assert.equal((await call("POST", "/api/questions/settings", { auto_resume: 1 })).statusCode, 400);
  });
});
