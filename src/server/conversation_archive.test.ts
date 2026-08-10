// Audit ticket unique 2026-08-10, P1 #21.
//
// La sidebar n'offrait aucune action sur une conversation : ni renommage, ni
// retrait. Le renommage passait déjà par PATCH /api/conversations/:id ; il
// manquait un moyen de SORTIR une conversation de la liste.
//
// Choix vérifié ici : on ARCHIVE, on ne supprime pas. Une suppression serait
// irréversible sur une app exposée sur Internet ; l'archivage retire de la
// liste sans toucher aux messages.

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

const temp = mkdtempSync(join(tmpdir(), "boby-conv-archive-"));
process.env.BOBY_DB_PATH = join(temp, "test.sqlite");
process.env.BOBY_LOG_DIR = join(temp, "logs");
process.env.BOBY_AUDIT_JSONL_PATH = join(temp, "audit.jsonl");

const {
  createConversation,
  getConversation,
  insertMessage,
  listConversations,
  listMessages,
  setConversationArchived,
} = await import("./db.ts");

describe("archivage d'une conversation", () => {
  it("retire la conversation de la liste par défaut", () => {
    const keep = createConversation("à garder", "direct", null);
    const drop = createConversation("à archiver", "direct", null);

    assert.equal(setConversationArchived(drop.id, true), true);

    const ids = listConversations().map((c) => c.id);
    assert.ok(ids.includes(keep.id), "la conversation active reste listée");
    assert.ok(!ids.includes(drop.id), "l'archivée sort de la liste");
  });

  it("ne détruit AUCUN message — l'archivage est réversible", () => {
    const conv = createConversation("avec contenu", "direct", null);
    insertMessage({
      conversation_id: conv.id,
      role: "user",
      author_id: "user",
      author_name: "Vous",
      content: "message à préserver",
      status: "done",
    });

    setConversationArchived(conv.id, true);

    assert.equal(listMessages(conv.id).length, 1, "les messages survivent");
    assert.ok(getConversation(conv.id), "la conversation existe toujours");

    // Désarchivage : elle revient exactement comme avant.
    assert.equal(setConversationArchived(conv.id, false), true);
    assert.ok(listConversations().some((c) => c.id === conv.id));
  });

  it("reste listable explicitement quand on le demande", () => {
    const conv = createConversation("archivée visible", "direct", null);
    setConversationArchived(conv.id, true);
    assert.ok(listConversations(true).some((c) => c.id === conv.id));
  });

  it("rend false sur un id inconnu (404 côté route)", () => {
    assert.equal(setConversationArchived("id-qui-n-existe-pas", true), false);
  });
});
