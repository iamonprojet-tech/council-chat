// Audit ticket unique 2026-08-10, #49 — « Nouvelle conversation à partir d'un
// résumé ». Avant : quand une conversation devenait trop lourde, la seule
// issue était d'en ouvrir une vide et de tout perdre.
//
// Vérifie aussi #48 côté serveur : les traces de runs ne repartent plus en
// entier dans le contexte.

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-summarize-restart-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");

const { buildApp, SESSION_TTL, SESSION_COOKIE } = await import("../app.ts");
const { createAuthSession, createConversation, insertMessage, listMessages, updateMessage } = await import("../db.ts");
const { historyTurns } = await import("../orchestrator.ts");

let app: Awaited<ReturnType<typeof buildApp>>["app"];
let cookie: string;

before(async () => {
  const built = await buildApp({ port: 9994 });
  app = built.app;
  await app.ready();
  cookie = `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}`;
});

after(async () => {
  await app.close();
  rmSync(TMP, { recursive: true, force: true });
});

/** Conversation garnie de `n` échanges. */
function conversationGarnie(n: number, tailleReponse = 200): string {
  const conv = createConversation("Longue conversation", "direct", null);
  for (let i = 0; i < n; i++) {
    insertMessage({
      conversation_id: conv.id,
      role: "user",
      author_id: "user",
      author_name: "Vous",
      tier: 1,
      content: `question numéro ${i} sur le sujet du moment`,
      status: "done",
    });
    insertMessage({
      conversation_id: conv.id,
      role: "assistant",
      author_id: "claude",
      author_name: "Claude",
      tier: 1,
      content: `réponse ${i} `.padEnd(tailleReponse, "z"),
      status: "done",
    });
  }
  return conv.id;
}

describe("#49 repartir d'un résumé", () => {
  it("crée une conversation neuve amorcée par le résumé de l'ancienne", async () => {
    const id = conversationGarnie(30);
    const res = await app.inject({
      method: "POST",
      url: `/api/conversations/${id}/summarize-restart`,
      headers: { cookie },
    });
    assert.equal(res.statusCode, 200, res.body);
    const j = res.json() as { ok: boolean; conversation: { id: string; title: string } };
    assert.equal(j.ok, true);
    assert.notEqual(j.conversation.id, id, "la nouvelle conversation doit être distincte");
    assert.match(j.conversation.title, /suite/);

    const messages = listMessages(j.conversation.id);
    assert.equal(messages.length, 1, "la nouvelle conversation démarre sur le seul résumé");
    assert.match(messages[0]!.content, /Résumé des \d+ tours/);
    assert.match(messages[0]!.content, /question numéro 29/, "les derniers échanges doivent survivre");
  });

  it("le résumé pèse une fraction de l'original", async () => {
    const id = conversationGarnie(60, 2_000);
    const avant = listMessages(id).reduce((n, m) => n + m.content.length, 0);
    const res = await app.inject({
      method: "POST",
      url: `/api/conversations/${id}/summarize-restart`,
      headers: { cookie },
    });
    const j = res.json() as { conversation: { id: string } };
    const apres = listMessages(j.conversation.id).reduce((n, m) => n + m.content.length, 0);

    assert.ok(avant > 100_000, `précondition : conversation lourde (${avant})`);
    assert.ok(apres < avant / 10, `résumé à ${apres} caractères pour ${avant} d'origine`);
  });

  it("ne touche pas à la conversation d'origine", async () => {
    const id = conversationGarnie(5);
    const avant = listMessages(id).length;
    await app.inject({
      method: "POST",
      url: `/api/conversations/${id}/summarize-restart`,
      headers: { cookie },
    });
    assert.equal(listMessages(id).length, avant, "rien ne doit être supprimé ni modifié");
  });

  it("la provenance « pièce jointe » passe à la suite : elle reste confinée", async () => {
    const id = conversationGarnie(2);
    const marque = listMessages(id)[0]!;
    updateMessage(marque.id, { meta: { from_attachment: true } });
    const res = await app.inject({ method: "POST", url: `/api/conversations/${id}/summarize-restart`, headers: { cookie } });
    const j = res.json() as { conversation: { id: string } };
    assert.equal(listMessages(j.conversation.id)[0]!.meta?.from_attachment, true);
  });

  it("refuse une conversation vide au lieu d'en créer une sans amorce", async () => {
    const vide = createConversation("Vide", "direct", null);
    const res = await app.inject({
      method: "POST",
      url: `/api/conversations/${vide.id}/summarize-restart`,
      headers: { cookie },
    });
    assert.equal(res.statusCode, 400);
  });

  it("répond 404 sur une conversation inconnue", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/conversations/inexistante/summarize-restart",
      headers: { cookie },
    });
    assert.equal(res.statusCode, 404);
  });
});

describe("#48 le contexte envoyé aux modèles est borné", () => {
  it("un historique énorme ne repart pas en entier", () => {
    const id = conversationGarnie(200, 3_000);
    const brut = listMessages(id).reduce((n, m) => n + m.content.length, 0);
    const envoye = historyTurns(id, "direct").reduce((n, t) => n + t.content.length, 0);

    assert.ok(brut > 600_000, `précondition : historique massif (${brut})`);
    assert.ok(envoye <= 120_000, `contexte envoyé : ${envoye} caractères`);
  });

  it("le débat, qui multiplie les appels, reçoit moins que le mode direct", () => {
    const id = conversationGarnie(200, 3_000);
    const direct = historyTurns(id, "direct").reduce((n, t) => n + t.content.length, 0);
    const debat = historyTurns(id, "debate").reduce((n, t) => n + t.content.length, 0);
    assert.ok(debat < direct, `débat ${debat} doit être sous direct ${direct}`);
  });

  it("une trace de run n'est jamais recopiée en entier", () => {
    const conv = createConversation("Avec run", "direct", null);
    insertMessage({
      conversation_id: conv.id,
      role: "user",
      author_id: "user",
      author_name: "Vous",
      tier: 1,
      content: "lance le moteur",
      status: "done",
    });
    insertMessage({
      conversation_id: conv.id,
      role: "assistant",
      author_id: "engine",
      author_name: "🏗️ Moteur boby",
      tier: 1,
      content: `OBJECTIF\n${"appel d'outil ".repeat(5_000)}`,
      status: "done",
      meta: { runId: "run-42" },
    });

    const turns = historyTurns(conv.id, "direct");
    const trace = turns.find((t) => t.name.includes("Moteur"));
    assert.ok(trace, "la trace doit rester présente, sous forme condensée");
    assert.ok(trace.content.length < 3_000, `trace à ${trace.content.length} caractères`);
    assert.match(trace.content, /run-42/, "le run doit rester référencé par son identifiant");
  });
});
