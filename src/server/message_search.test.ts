// Recherche plein texte dans les messages (plan v3 2.3, LibreChat 11).
//
// ⌘K ne voyait que les titres : « Perrin » doit trouver une discussion dont le
// titre ne contient pas « Perrin ». Index FTS5 en contenu externe sur
// `messages`, tenu à jour par déclencheurs ; route GET /api/search?q=.

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-message-search-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
process.env.BOBY_LOG_DIR = join(TMP, "logs");
process.env.BOBY_AUDIT_JSONL_PATH = join(TMP, "audit.jsonl");

// Base « d'avant » : un message existe avant que l'index ne soit créé.
const legacy = new DatabaseSync(process.env.BOBY_DB_PATH);
legacy.exec(`
  CREATE TABLE conversations (id TEXT PRIMARY KEY, title TEXT NOT NULL,
    mode TEXT NOT NULL DEFAULT 'direct', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE messages (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    role TEXT NOT NULL, author_id TEXT NOT NULL, author_name TEXT NOT NULL, tier INTEGER NOT NULL DEFAULT 1,
    round INTEGER NOT NULL DEFAULT 0, content TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'done',
    meta TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL);
  INSERT INTO conversations VALUES ('legacy-conv', 'Ancienne', 'direct', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
  INSERT INTO messages (id, conversation_id, role, author_id, author_name, content, created_at)
    VALUES ('legacy-msg', 'legacy-conv', 'user', 'user', 'Vous', 'Le devis du plombier Perrin', '2026-01-01T00:00:00Z');
`);
legacy.close();

const { buildApp, SESSION_COOKIE, SESSION_TTL } = await import("./app.ts");
const {
  createAuthSession, createConversation, db, ensureMessageSearchIndex, insertMessage, isMessageSearchReady,
  setConversationArchived, updateMessage,
} = await import("./db.ts");
const { searchMessages } = await import("./message_search.ts");

let app: Awaited<ReturnType<typeof buildApp>>["app"];
let cookie: string;

function say(conversationId: string, content: string): string {
  return insertMessage({
    conversation_id: conversationId, role: "assistant", author_id: "claude", author_name: "Claude", content,
  }).id;
}

type Hit = {
  conversationId: string; conversationTitle: string; messageId: string; role: string;
  authorName: string; createdAt: string; score: number; excerpt: Array<{ text: string; match: boolean }>;
};

async function search(query: string): Promise<{ status: number; body: { results?: Hit[]; error?: string } }> {
  const res = await app.inject({ method: "GET", url: `/api/search?${query}`, headers: { cookie } });
  return { status: res.statusCode, body: res.json() };
}

function integrityOk(): void {
  db.exec("INSERT INTO messages_fts(messages_fts, rank) VALUES ('integrity-check', 1)");
}

before(async () => {
  const built = await buildApp({ port: 0, labIsolated: true });
  app = built.app;
  await app.ready();
  cookie = `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}`;
});

after(async () => {
  await app.close();
  rmSync(TMP, { recursive: true, force: true });
});

describe("index FTS5 des messages", () => {
  it("remplit l'index avec les messages antérieurs à la migration, sans doublon si elle repasse", () => {
    assert.deepEqual(searchMessages("Perrin").map((h) => h.messageId), ["legacy-msg"]);
    ensureMessageSearchIndex();
    assert.equal(searchMessages("Perrin").length, 1);
    integrityOk();
  });

  it("indexe à l'insertion, suit la mise à jour du contenu et oublie la suppression", () => {
    const conv = createConversation("Sans rapport", "direct", null);
    const id = say(conv.id, "brouillon provisoire");
    assert.deepEqual(searchMessages("brouillon").map((h) => h.messageId), [id]);

    updateMessage(id, { content: "réponse définitive", status: "done" });
    assert.equal(searchMessages("brouillon").length, 0);
    assert.deepEqual(searchMessages("definitive").map((h) => h.messageId), [id]);

    db.prepare("DELETE FROM messages WHERE id = ?").run(id);
    assert.equal(searchMessages("definitive").length, 0);
    integrityOk();
  });

  it("ignore les accents et la casse : « electricite » trouve « L'Électricité »", () => {
    const conv = createConversation("Travaux", "direct", null);
    const id = say(conv.id, "La facture d'Électricité a doublé");
    assert.deepEqual(searchMessages("electricite").map((h) => h.messageId), [id]);
    assert.deepEqual(searchMessages("électri").map((h) => h.messageId), [id], "préfixe");
    for (const single of ["é", "e\u0301", "É.", "l'é"]) {
      assert.equal(searchMessages(single).length, 0, `pas de préfixe d'une seule lettre : ${single}`);
    }
  });
});

describe("GET /api/search", () => {
  it("renvoie discussion, message, date, score et extrait balisé en segments de texte", async () => {
    const conv = createConversation("Chantier salle de bain", "direct", null);
    const id = say(conv.id, "Le carreleur passe jeudi. <b>Prévoir</b> la faïence.");
    const { status, body } = await search("q=faience");
    assert.equal(status, 200);
    assert.equal(body.results?.length, 1);
    const hit = body.results![0];
    assert.equal(hit.conversationId, conv.id);
    assert.equal(hit.conversationTitle, "Chantier salle de bain");
    assert.equal(hit.messageId, id);
    assert.equal(hit.role, "assistant");
    assert.equal(hit.authorName, "Claude");
    assert.match(hit.createdAt, /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(typeof hit.score, "number");
    assert.deepEqual(hit.excerpt.filter((s) => s.match).map((s) => s.text), ["faïence"]);
    assert.equal(hit.excerpt.map((s) => s.text).join(""), "Le carreleur passe jeudi. <b>Prévoir</b> la faïence.");
  });

  it("ne surligne pas un message qui contient déjà les marqueurs internes, sans amputer son texte", async () => {
    const conv = createConversation("Marqueurs", "direct", null);
    say(conv.id, "\uFDD0piège\uFDD1 tapirmarque");
    const hit = (await search("q=tapirmarque")).body.results![0];
    assert.deepEqual(hit.excerpt, [{ text: "\uFDD0piège\uFDD1 tapirmarque", match: false }]);
  });

  it("classe par pertinence bm25 (le plus pertinent d'abord)", async () => {
    const conv = createConversation("Classement", "direct", null);
    const weak = say(conv.id, "zygomar une fois au milieu d'une longue phrase qui parle de tout autre chose encore");
    const strong = say(conv.id, "zygomar zygomar zygomar");
    const ids = (await search("q=zygomar")).body.results!.map((h) => h.messageId);
    assert.deepEqual(ids, [strong, weak]);
  });

  it("n'affiche jamais une discussion archivée ni un message orphelin", async () => {
    const archived = createConversation("Archivée", "direct", null);
    say(archived.id, "quokkaarchive secret");
    setConversationArchived(archived.id, true);
    db.exec("PRAGMA foreign_keys = OFF");
    db.prepare(`INSERT INTO messages (id, conversation_id, role, author_id, author_name, content, created_at)
      VALUES ('orphan', 'disparue', 'user', 'user', 'Vous', 'quokkaarchive orphelin', '2026-01-01T00:00:00Z')`).run();
    db.exec("PRAGMA foreign_keys = ON");
    assert.deepEqual((await search("q=quokkaarchive")).body.results, []);
    assert.deepEqual((await search(`q=${encodeURIComponent("quokkaarchive OR secret")}`)).body.results, []);
  });

  it("borne la limite : 20 par défaut, 50 au plus, 400 si invalide", async () => {
    const conv = createConversation("Volume", "direct", null);
    for (let i = 0; i < 60; i += 1) say(conv.id, `wombatvolume numéro ${i}`);
    assert.equal((await search("q=wombatvolume")).body.results?.length, 20);
    assert.equal((await search("q=wombatvolume&limit=5")).body.results?.length, 5);
    assert.equal((await search("q=wombatvolume&limit=500")).body.results?.length, 50);
    assert.equal((await search(`q=wombatvolume&limit=${"9".repeat(30)}`)).body.results?.length, 50);
    for (const bad of ["0", "-1", "abc", "2.5"]) {
      assert.equal((await search(`q=wombatvolume&limit=${bad}`)).status, 400, bad);
    }
  });

  it("répond 400 clair si q est absent, vide ou trop long", async () => {
    for (const query of ["", "q=", "q=%20%20", `q=${"a".repeat(201)}`, "q=a&q=b"]) {
      const { status, body } = await search(query);
      assert.equal(status, 400, query);
      assert.equal(typeof body.error, "string");
    }
  });

  it("répond 503 sans FTS5 dans la build SQLite, sans empêcher le démarrage", async () => {
    assert.equal(ensureMessageSearchIndex(false), false);
    assert.equal(isMessageSearchReady(), false);
    assert.equal((await search("q=Perrin")).status, 503);
    assert.equal(ensureMessageSearchIndex(), true);
    assert.equal((await search("q=Perrin")).status, 200);
  });

  it("exige une session comme les autres routes de lecture", async () => {
    const res = await app.inject({ method: "GET", url: "/api/search?q=Perrin" });
    assert.equal(res.statusCode, 401);
  });

  it("neutralise toute syntaxe FTS5/SQL : jamais d'erreur 500 ni de sortie du filtre", async () => {
    const archived = createConversation("Archivée bis", "direct", null);
    say(archived.id, "ornithorynque content NEAR DROP messages");
    setConversationArchived(archived.id, true);
    const conv = createConversation("Visible", "direct", null);
    const visible = say(conv.id, "ornithorynque visible");
    const attacks = [
      "\"", "'", ")", "(", "NEAR(", "NEAR(ornithorynque content)", "*", "ornithorynque*", "content:ornithorynque",
      "{content}:x", "OR", "ornithorynque OR content", "AND", "NOT", "--", ";DROP TABLE messages;--",
      "' OR 1=1 --", "\" OR \"\"=\"", "^ornithorynque", "a\u0000b", "\u0001\u001f\u007f", "x:y:z", "+", "-ornithorynque",
      "ornithorynque ".repeat(14).trim(), "\uFDD0ornithorynque\uFDD1", "«ornithorynque»", "“ornithorynque”",
      "\u{10D50}", "ornithorynque \u{1FAE8}",
    ];
    for (const attack of attacks) {
      const { status, body } = await search(`q=${encodeURIComponent(attack)}`);
      assert.equal(status, 200, `${JSON.stringify(attack)} → ${status} ${JSON.stringify(body)}`);
      for (const hit of body.results!) {
        assert.equal(hit.conversationId, conv.id, `${JSON.stringify(attack)} sort du filtre`);
        assert.equal(hit.messageId, visible);
      }
    }
    assert.equal((await search("q=%ED%A0%80ornithorynque")).status < 500, true, "UTF-8 invalide");
    assert.ok(db.prepare("SELECT count(*) AS n FROM messages").get(), "la table existe toujours");
    integrityOk();
  });
});
