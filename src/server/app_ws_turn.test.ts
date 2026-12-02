// Spec 006 — le tour WebSocket passe par `startServerTurn`, partagé avec la
// relance serveur d'une réponse à une question. Vraie socket (app.inject ne
// fait pas d'upgrade), connecteur mock : aucun réseau, aucun spawn.
//
// Verrouille : (1) un `send` produit le message utilisateur, la réponse du
// mock et `turn.complete` ; (2) un second `send` pendant le tour est refusé
// « Un tour est encore actif » sans rien écrire.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";

const TMP = mkdtempSync(join(tmpdir(), "boby-ws-turn-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
process.env.BOBY_KEYCHAIN_FILE = join(TMP, "secrets.json");
process.env.NODE_ENV = "test";

const { buildApp, SESSION_COOKIE, SESSION_TTL } = await import("./app.ts");
const { createAuthSession, createConversation, listMessages } = await import("./db.ts");

interface Evenement { type: string; message?: { role: string; author_id: string; content: string; status: string }; conversationId?: string }

test("un tour WebSocket avec le connecteur mock aboutit, un second envoi concurrent est refusé", async () => {
  const { app } = await buildApp({ port: 0 });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const addr = app.server.address();
  assert.ok(addr && typeof addr === "object", "adresse d'écoute attendue");
  const sid = createAuthSession(SESSION_TTL).id;
  const ws = new WebSocket(`ws://127.0.0.1:${addr.port}/ws`, { headers: { cookie: `${SESSION_COOKIE}=${sid}` } });
  const events: Evenement[] = [];
  ws.on("message", (raw: Buffer) => { events.push(JSON.parse(raw.toString()) as Evenement); });
  await new Promise<void>((resolve, reject) => {
    ws.on("open", () => resolve());
    ws.on("close", () => reject(new Error("socket refusée à l'upgrade")));
    setTimeout(() => reject(new Error("upgrade WebSocket sans réponse")), 8000);
  });
  try {
    const conv = createConversation("ws", "direct", null);
    const requestId = "fe3f86c3-357d-4c93-bde9-d285d0ff53b5";
    const send = { clientRequestId: requestId, type: "send", conversationId: conv.id, mode: "direct", text: "Bonjour mock", participantIds: ["mock"] };
    ws.send(JSON.stringify(send));
    // Second envoi immédiat : le tour est actif, il doit être refusé sans écriture.
    ws.send(JSON.stringify({ ...send, clientRequestId: undefined, text: "Doublon" }));

    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline && !events.some((e) => e.type === "turn.complete")) {
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(events.some((e) => e.type === "turn.complete"), `turn.complete attendu, reçu : ${events.map((e) => e.type).join(",")}`);
    assert.ok(
      events.some((e) => e.type === "error" && /Un tour est encore actif/.test(String((e as { message?: unknown }).message))
        && (e as { conversationId?: unknown }).conversationId === conv.id),
      "le second envoi est refusé pendant le tour, refus relié à sa conversation",
    );
    const msgs = listMessages(conv.id);
    assert.deepEqual(msgs.map((m) => [m.role, m.author_id]), [["user", "user"], ["assistant", "mock"]]);
    assert.equal(msgs[0]!.content, "Bonjour mock");
    assert.equal(msgs[0]!.meta.client_request_id, requestId);
    ws.send(JSON.stringify(send));
    const deadlineReplay = Date.now() + 3000;
    while (Date.now() < deadlineReplay && events.filter(e => e.type === "message.created" && e.message?.role === "user").length < 2) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(events.filter(e => e.type === "message.created" && e.message?.role === "user").length, 2);
    assert.deepEqual(listMessages(conv.id).map(m => m.id), msgs.map(m => m.id));
    assert.equal(msgs[1]!.status, "done");
    assert.ok(events.some((e) => e.type === "message.created" && e.message?.role === "user"));
  } finally {
    try { ws.close(); } catch { /* déjà fermée */ }
    await app.close();
    rmSync(TMP, { recursive: true, force: true });
  }
});
