// Régression campagne UI 2026-09-02 — une conversation pouvait être archivée,
// mais aucune liste dédiée ne permettait de la retrouver puis la restaurer.

import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

const TMP = mkdtempSync(join(tmpdir(), "boby-conversation-restore-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
process.env.BOBY_LOG_DIR = join(TMP, "logs");
process.env.BOBY_AUDIT_JSONL_PATH = join(TMP, "audit.jsonl");

const { buildApp, SESSION_COOKIE, SESSION_TTL } = await import("./app.ts");
const {
  createAuthSession,
  createConversation,
  db,
  getConversation,
  insertMessage,
  listMessages,
  setConversationArchived,
} = await import("./db.ts");

let app: Awaited<ReturnType<typeof buildApp>>["app"];
let cookie: string;
let activeId: string;
let archivedId: string;

before(async () => {
  const built = await buildApp({ port: 0, labIsolated: true });
  app = built.app;
  await app.ready();
  cookie = `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}`;

  activeId = createConversation("Conversation active", "direct", null).id;
  archivedId = createConversation("Conversation archivée", "direct", null).id;
  insertMessage({
    conversation_id: archivedId,
    role: "user",
    author_id: "user",
    author_name: "Vous",
    content: "contenu à préserver",
    status: "done",
  });
  setConversationArchived(archivedId, true);
});

after(async () => {
  await app.close();
  rmSync(TMP, { recursive: true, force: true });
});

describe("GET /api/conversations?scope=active|archived", () => {
  it("pagine les listes actives et archivées avec un ordre stable, y compris à date égale", async (t) => {
    const tie = db.prepare("UPDATE conversations SET updated_at=? WHERE id=?");
    const byScope = { active: [] as string[], archived: [] as string[] };
    t.after(() => {
      const remove = db.prepare("DELETE FROM conversations WHERE id=?");
      for (const id of [...byScope.active, ...byScope.archived]) remove.run(id);
    });
    for (let i = 0; i < 107; i++) {
      for (const scope of ["active", "archived"] as const) {
        const { id } = createConversation(`${scope} ${i}`, "direct");
        if (scope === "archived") setConversationArchived(id, true);
        tie.run("2099-01-01T00:00:00.000Z", id);
        byScope[scope].push(id);
      }
    }
    const readIds = async (query: string): Promise<string[]> => {
      const res = await app.inject({ method: "GET", url: `/api/conversations${query}`, headers: { cookie } });
      assert.equal(res.statusCode, 200);
      return res.json().conversations.map((c: { id: string }) => c.id);
    };
    for (const scope of ["active", "archived"] as const) {
      const base = `?scope=${scope}`;
      const all = await readIds(base);
      assert.deepEqual(all.slice(0, 107), byScope[scope]);
      for (const offset of [0, 50, 100, 1000]) {
        assert.deepEqual(await readIds(`${base}&limit=50&offset=${offset}`), all.slice(offset, offset + 50));
      }
      assert.deepEqual(await readIds(`${base}&limit=50`), all.slice(0, 50));
      assert.deepEqual(await readIds(`${base}&offset=50`), all.slice(50, 100));
      assert.deepEqual(await readIds(`${base}&limit=500`), all);
      if (scope === "active") assert.deepEqual(await readIds(""), all);
    }
  });

  it("refuse les tailles et décalages de pagination non valides", async () => {
    for (const query of ["limit=0", "limit=-1", "limit=501", "limit=1.5", "limit=", "limit=1e2", "limit=1&limit=2", "offset=-1", "offset=", "offset=0.5", "offset=x", "offset=9007199254740992"]) {
      const res = await app.inject({ method: "GET", url: `/api/conversations?${query}`, headers: { cookie } });
      assert.equal(res.statusCode, 400, query);
    }
  });

  it("sépare strictement les conversations actives et archivées", async () => {
    const active = await app.inject({
      method: "GET",
      url: "/api/conversations?scope=active",
      headers: { cookie },
    });
    const archived = await app.inject({
      method: "GET",
      url: "/api/conversations?scope=archived",
      headers: { cookie },
    });

    assert.equal(active.statusCode, 200, active.body);
    assert.equal(archived.statusCode, 200, archived.body);
    assert.deepEqual(
      (active.json() as { conversations: Array<{ id: string }> }).conversations.map((c) => c.id),
      [activeId],
    );
    assert.deepEqual(
      (archived.json() as { conversations: Array<{ id: string }> }).conversations.map((c) => c.id),
      [archivedId],
    );
  });

  it("garde active par défaut et refuse tout scope hors contrat", async () => {
    const defaultScope = await app.inject({
      method: "GET",
      url: "/api/conversations",
      headers: { cookie },
    });
    assert.deepEqual(
      (defaultScope.json() as { conversations: Array<{ id: string }> }).conversations.map((c) => c.id),
      [activeId],
    );

    for (const scope of ["all", "ARCHIVED", "inconnu"]) {
      const response = await app.inject({
        method: "GET",
        url: `/api/conversations?scope=${scope}`,
        headers: { cookie },
      });
      assert.equal(response.statusCode, 400, `${scope}: ${response.body}`);
      assert.match(response.body, /active.*archived/i);
    }
  });
});

describe("restauration d'une conversation", () => {
  it("la remet dans la liste active sans lire, modifier ni supprimer ses messages", async () => {
    const before = listMessages(archivedId).map((message) => ({ ...message }));
    const restore = await app.inject({
      method: "POST",
      url: `/api/conversations/${archivedId}/archive`,
      headers: { cookie, "content-type": "application/json" },
      payload: { archived: false },
    });

    assert.equal(restore.statusCode, 200, restore.body);
    assert.deepEqual(restore.json(), { ok: true, archived: false });
    assert.deepEqual(listMessages(archivedId), before, "la restauration ne touche pas aux messages");

    const active = await app.inject({
      method: "GET",
      url: "/api/conversations?scope=active",
      headers: { cookie },
    });
    const archived = await app.inject({
      method: "GET",
      url: "/api/conversations?scope=archived",
      headers: { cookie },
    });
    assert.ok(
      (active.json() as { conversations: Array<{ id: string }> }).conversations.some((c) => c.id === archivedId),
    );
    assert.ok(
      !(archived.json() as { conversations: Array<{ id: string }> }).conversations.some((c) => c.id === archivedId),
    );
  });

  it("refuse un type archived malformé sans restaurer la conversation", async () => {
    setConversationArchived(archivedId, true);
    const restore = await app.inject({
      method: "POST",
      url: `/api/conversations/${archivedId}/archive`,
      headers: { cookie, "content-type": "application/json" },
      payload: { archived: "oui" },
    });

    assert.equal(restore.statusCode, 400, restore.body);
    assert.ok(getConversation(archivedId)?.archived_at);
  });

  it("refuse aussi un body scalaire et archive par défaut sans body", async () => {
    const malformed = await app.inject({
      method: "POST",
      url: `/api/conversations/${activeId}/archive`,
      headers: { cookie, "content-type": "application/json" },
      payload: "non",
    });
    assert.equal(malformed.statusCode, 400, malformed.body);
    assert.equal(getConversation(activeId)?.archived_at, null);

    const archivedByDefault = await app.inject({
      method: "POST",
      url: `/api/conversations/${activeId}/archive`,
      headers: { cookie },
    });
    assert.equal(archivedByDefault.statusCode, 200, archivedByDefault.body);
    assert.deepEqual(archivedByDefault.json(), { ok: true, archived: true });
    assert.ok(getConversation(activeId)?.archived_at);
  });
});
