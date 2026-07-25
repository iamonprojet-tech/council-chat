// Régression : /ws/classroom/:id était monté SANS contrôle d'origine ni de
// session. Le hook onRequest global ne garde que /api/*, donc une WS sous /ws/
// doit vérifier elle-même — comme /ws (app.ts) et /ws/terminal (terminal.ts).
// Vérifié le 2026-07-25 : handshake accepté depuis Internet sans cookie.
//
// On teste sur une vraie socket (app.inject ne fait pas d'upgrade WebSocket).

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";

process.env.BOBY_DB_PATH = join(mkdtempSync(join(tmpdir(), "boby-classroom-ws-")), "test.sqlite");
process.env.BOBY_CLASSROOM_ENABLED = "1";
const { buildApp } = await import("../app.ts");

// On assertionne sur le MOTIF, pas seulement sur le code : le handler ferme
// aussi en 1008 quand le run est introuvable. Sans discriminer, le test passerait
// même sans garde d'authentification.
interface Closed { code: number; reason: string }

/** Ouvre une WS et résout la fermeture (code 0 si elle reste ouverte). */
function closeInfo(url: string, headers: Record<string, string> = {}): Promise<Closed> {
  return new Promise((resolve) => {
    const ws = new WebSocket(url, { headers });
    const timer = setTimeout(() => {
      try { ws.close(); } catch { /* déjà fermée */ }
      resolve({ code: 0, reason: "restée ouverte" });
    }, 4000);
    ws.on("close", (code: number, reason: Buffer) => {
      clearTimeout(timer);
      resolve({ code, reason: reason.toString() });
    });
    ws.on("error", () => { /* le close suit */ });
  });
}

test("/ws/classroom/:id refuse une connexion sans session", async () => {
  const { app } = await buildApp({ port: 0 });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const addr = app.server.address();
  assert.ok(addr && typeof addr === "object", "adresse d'écoute attendue");
  const base = `ws://127.0.0.1:${addr.port}`;
  try {
    const anon = await closeInfo(`${base}/ws/classroom/probe-sans-session`);
    assert.equal(anon.code, 1008, "sans cookie de session : fermeture 1008 attendue");
    assert.equal(
      anon.reason,
      "non authentifié",
      `refus attendu pour absence de session, reçu « ${anon.reason} »`,
    );
    // Origine étrangère : le hook onRequest global répond 403 AVANT l'upgrade,
    // donc le client voit 1006 (handshake refusé) plutôt qu'un close frame 1008.
    // Le contrôle d'origine dans le handler reste la ceinture si la WS venait à
    // être montée hors de ce hook.
    const foreign = await closeInfo(`${base}/ws/classroom/probe-origin`, {
      origin: "https://evil.example",
    });
    assert.ok(
      foreign.code === 1006 || foreign.code === 1008,
      `origine étrangère : connexion refusée attendue, reçu ${foreign.code}`,
    );
  } finally {
    await app.close();
  }
});

test("trustProxy loopback : req.ip vient du X-Forwarded-For du proxy local", async () => {
  const { app } = await buildApp({ port: 0 });
  await app.ready();
  const { listAuditEvents } = await import("../db.ts");
  try {
    await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { token: "mauvais-token-trustproxy" },
      remoteAddress: "127.0.0.1",
      headers: { "x-forwarded-for": "203.0.113.7" },
    });
    const events = listAuditEvents(20) as Array<{ kind: string; payload?: { ip?: string } }>;
    const failure = events.find((e) => e.kind === "auth.login.failed");
    assert.ok(failure, "un événement auth.login.failed est attendu");
    assert.equal(
      failure.payload?.ip,
      "203.0.113.7",
      "l'IP auditée doit être celle du client, pas la loopback du proxy",
    );
  } finally {
    await app.close();
  }
});
