// Suppression définitive refusée tant qu'un tour tient la discussion (réponse en cours, ou projet confié qui finit d'écrire après un arrêt).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.BOBY_DB_PATH = join(mkdtempSync(join(tmpdir(), "boby-suppression-")), "t.sqlite");
const { buildApp, SESSION_TTL, SESSION_COOKIE } = await import("../app.ts");
const { createAuthSession, createConversation, setConversationArchived } = await import("../db.ts");

test("discussion tenue par un tour : 409 ; une fois libérée : supprimée", async () => {
  const built = await buildApp({ port: 9984 });
  try {
    const cookie = `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}`;
    const conv = createConversation("t", "boby");
    setConversationArchived(conv.id, true);
    built.discussionControllers.set(conv.id, new AbortController());
    const occupee = await built.app.inject({ method: "DELETE", url: `/api/conversations/${conv.id}`, headers: { cookie }, payload: { confirm: true } });
    assert.equal(occupee.statusCode, 409);
    assert.match(occupee.json().error, /travaille encore/);
    built.discussionControllers.delete(conv.id);
    const libre = await built.app.inject({ method: "DELETE", url: `/api/conversations/${conv.id}`, headers: { cookie }, payload: { confirm: true } });
    assert.equal(libre.statusCode, 200);
  } finally { await built.app.close(); }
});
