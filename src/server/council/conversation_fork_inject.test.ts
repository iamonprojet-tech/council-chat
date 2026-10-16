// Spec 005 — « Repartir d'ici » : fork d'une conversation jusqu'à un message.

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-conversation-fork-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");

const { buildApp, SESSION_TTL, SESSION_COOKIE } = await import("../app.ts");
const { createAuthSession, createConversation, insertMessage, listMessages, updateConversation, getConversation } =
  await import("../db.ts");

let app: Awaited<ReturnType<typeof buildApp>>["app"];
let cookie: string;

before(async () => {
  const built = await buildApp({ port: 9995 });
  app = built.app;
  await app.ready();
  cookie = `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}`;
});

after(async () => {
  await app.close();
  rmSync(TMP, { recursive: true, force: true });
});

function fork(convId: string, body?: Record<string, unknown>) {
  return app.inject({
    method: "POST",
    url: `/api/conversations/${convId}/fork`,
    headers: body ? { cookie, "content-type": "application/json" } : { cookie },
    payload: body,
  });
}

/** Conversation en mode débat, projet nul, contexte posé, 3 échanges (6 messages). */
function conversationGarnie(): { id: string; messageIds: string[] } {
  const conv = createConversation("Archi rate-limiting", "debate", null);
  updateConversation(conv.id, { contextPath: "/tmp/ctx.md" });
  const ids: string[] = [];
  for (let i = 0; i < 3; i++) {
    ids.push(
      insertMessage({
        conversation_id: conv.id,
        role: "user",
        author_id: "user",
        author_name: "Vous",
        tier: 1,
        round: i + 1,
        content: `question ${i}`,
        status: "done",
      }).id,
    );
    ids.push(
      insertMessage({
        conversation_id: conv.id,
        role: "assistant",
        author_id: "claude",
        author_name: "Claude",
        tier: 1,
        round: i + 1,
        content: `réponse ${i}`,
        // i=1 en erreur (doit rester `error`), i=2 en streaming (devient `done`).
        status: i === 2 ? "streaming" : i === 1 ? "error" : "done",
        // i=0 porte une référence de workflow : ne doit PAS être recopiée (boutons actifs).
        meta: i === 0 ? { k: 0, workflow_id: "wf-source", payload_sha256: "abc" } : { k: i },
        thinking: i === 0 ? "réflexion 0" : null,
      }).id,
    );
  }
  return { id: conv.id, messageIds: ids };
}

describe("POST /api/conversations/:id/fork", () => {
  it("404 conversation inconnue", async () => {
    assert.equal((await fork("inconnue", { messageId: "x" })).statusCode, 404);
  });

  it("400 sans messageId, 400 message d'une autre conversation", async () => {
    const a = conversationGarnie();
    const b = conversationGarnie();
    assert.equal((await fork(a.id, {})).statusCode, 400);
    assert.equal((await fork(a.id)).statusCode, 400);
    const res = await fork(a.id, { messageId: b.messageIds[0] });
    assert.equal(res.statusCode, 400);
    assert.match(res.json().error, /n'appartient pas/);
  });

  it("200 : copie jusqu'au message inclus, nouveaux ids, statut done, contexte repris, origine intacte", async () => {
    const src = conversationGarnie();
    const target = src.messageIds[3]; // 4e message = réponse 1
    const res = await fork(src.id, { messageId: target });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.equal(body.ok, true);
    assert.equal(body.copied, 4);
    assert.deepEqual(body.from, { conversationId: src.id, messageId: target });

    const conv = body.conversation as { id: string; title: string; mode: string; project_id: string | null; context_path: string | null };
    assert.equal(conv.title, "Archi rate-limiting — variante");
    assert.equal(conv.mode, "debate");
    assert.equal(conv.project_id, null);
    assert.equal(conv.context_path, "/tmp/ctx.md", "la réponse reflète le contexte persisté (finding Codex)");
    assert.equal(getConversation(conv.id)?.context_path, "/tmp/ctx.md");

    const copied = listMessages(conv.id);
    assert.deepEqual(
      copied.map((m) => m.content),
      ["question 0", "réponse 0", "question 1", "réponse 1"],
      "ordre d'origine, arrêt sur la cible incluse",
    );
    assert.equal(new Set(copied.map((m) => m.id)).size, 4);
    assert.ok(copied.every((m) => !src.messageIds.includes(m.id)), "nouveaux ids");
    assert.deepEqual(
      copied.map((m) => m.status),
      ["done", "done", "done", "error"],
      "un message en erreur reste en erreur (finding Codex) ; seuls streaming/pending deviennent done",
    );
    assert.equal(copied[1].thinking, "réflexion 0");
    assert.deepEqual(copied[1].meta, { k: 0, payload_sha256: "abc" }, "workflow_id retiré : aucun bouton actif sur le workflow source");
    assert.deepEqual(copied.map((m) => m.round), [1, 1, 2, 2]);

    assert.equal(listMessages(src.id).length, 6, "origine intacte");
  });

  it("200 : fork sur le premier message → un seul message copié ; message streaming copié en done", async () => {
    const src = conversationGarnie();
    const first = await fork(src.id, { messageId: src.messageIds[0] });
    assert.equal(first.json().copied, 1);

    const last = await fork(src.id, { messageId: src.messageIds[5] });
    assert.equal(last.json().copied, 6);
    const copied = listMessages(last.json().conversation.id);
    assert.equal(copied[5].status, "done");
  });

  it("before: true coupe avant le message (relancer, corriger) ; before non booléen → 400", async () => {
    const src = conversationGarnie();
    const res = await fork(src.id, { messageId: src.messageIds[2], before: true });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().copied, 2);
    assert.deepEqual(listMessages(res.json().conversation.id).map((m) => m.content), ["question 0", "réponse 0"]);
    // Relancer la toute première demande : variante vide, la demande sera renvoyée.
    const first = await fork(src.id, { messageId: src.messageIds[0], before: true });
    assert.equal(first.json().copied, 0);
    assert.equal(listMessages(first.json().conversation.id).length, 0);
    assert.equal((await fork(src.id, { messageId: src.messageIds[2], before: "oui" })).statusCode, 400);
    assert.equal((await fork(src.id, { messageId: src.messageIds[2], before: false })).json().copied, 3, "false = comportement d'origine");
  });
});
