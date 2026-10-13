// Anti-régression BOBY-AUDIT-0013 — fermeture WebSocket du terminal.
//
// Observé par l'audit externe en production (sonde WebSocket non authentifiée) :
//   /ws/terminal/abc  → close 1005 (aucun code), motif vide
//   /ws               → close 1008 « non authentifié »
//   /ws/classroom/abc → close 1008 « non authentifié »
//
// Diagnostic de l'audit : « corriger socket.close(1008,…) » dans terminal.ts.
// Ce n'était PAS la cause : ce `close(1008)` existe déjà. La cause réelle est
// que la route `/ws/terminal/:id` n'est ENREGISTRÉE que si
// `BOBY_TERMINAL_ENABLED=1`. En production le terminal est désactivé, donc
// aucune route ne répond et le client subit une fermeture sans code — une
// fonctionnalité absente qui se présente comme une panne inexpliquée.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import Fastify from "fastify";
import websocket from "@fastify/websocket";

const SCRATCH = mkdtempSync(join(tmpdir(), "boby-terminal-ws-"));
process.env.BOBY_DB_PATH = join(SCRATCH, "test.sqlite");
process.env.BOBY_DATA_ROOT = SCRATCH;
// Le terminal reste DÉSACTIVÉ : c'est la configuration de production auditée.
delete process.env.BOBY_TERMINAL_ENABLED;
const { buildApp, SESSION_COOKIE, SESSION_TTL } = await import("../app.ts");
const { createAuthSession } = await import("../db.ts");
const { registerTerminalRoutes } = await import("./terminal.ts");

interface Closed { code: number; reason: string; httpStatus?: number }

function closeInfo(url: string, headers: Record<string, string> = {}): Promise<Closed> {
  return new Promise((resolve) => {
    const ws = new WebSocket(url, { headers });
    let httpStatus: number | undefined;
    const timer = setTimeout(() => {
      try { ws.close(); } catch { /* déjà fermée */ }
      resolve({ code: 0, reason: "restée ouverte" });
    }, 4000);
    ws.on("close", (code: number, reason: Buffer) => {
      clearTimeout(timer);
      resolve({ code, reason: reason.toString(), ...(httpStatus === undefined ? {} : { httpStatus }) });
    });
    ws.on("unexpected-response", (_request, response) => {
      httpStatus = response.statusCode;
      response.resume();
      ws.terminate();
    });
    ws.on("error", () => { /* le close suit */ });
  });
}

test("/ws/terminal/:id ferme avec un code explicite, terminal désactivé compris", async () => {
  const { app } = await buildApp({ port: 0, labIsolated: true });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const addr = app.server.address();
  assert.ok(addr && typeof addr === "object", "adresse d'écoute attendue");
  const base = `ws://127.0.0.1:${addr.port}`;
  try {
    const anon = await closeInfo(`${base}/ws/terminal/sonde-sans-session`);
    assert.notEqual(anon.code, 1005, "1005 = fermeture sans code : diagnostic client impossible");
    assert.equal(anon.code, 1008, `code attendu 1008, reçu ${anon.code}`);
    // Un anonyme ne doit PAS apprendre l'état du drapeau d'activation :
    // l'authentification est refusée avant tout, comme sur /ws et /ws/classroom.
    assert.equal(
      anon.reason,
      "non authentifié",
      `motif attendu « non authentifié », reçu « ${anon.reason} »`,
    );

    // Homogénéité revendiquée par le finding : même code que les autres WS.
    const ws = await closeInfo(`${base}/ws`);
    assert.equal(ws.code, 1008);
    assert.equal(ws.reason, "non authentifié");

    const wrongOrigin = await closeInfo(`${base}/ws/terminal/sonde-origine`, {
      Origin: "https://untrusted.example.invalid",
    });
    assert.deepEqual(wrongOrigin, { code: 1006, reason: "", httpStatus: 403 }, "la politique globale refuse avant l'upgrade");

    const authenticated = await closeInfo(`${base}/ws/terminal/sonde-session`, {
      Cookie: `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}`,
    });
    assert.deepEqual(authenticated, { code: 1008, reason: "terminal désactivé" });
  } finally {
    await app.close();
  }
});

test("le handler terminal défend aussi l'origine avant l'authentification et ne crée aucune session", async () => {
  const app = Fastify();
  await app.register(websocket);
  let origin = false;
  let authenticated = false;
  const calls: string[] = [];
  registerTerminalRoutes(app, {
    originAllowed: () => { calls.push("origin"); return origin; },
    isAuthed: () => { calls.push("auth"); return authenticated; },
    trackAuthedSocket: () => { assert.fail("aucun terminal désactivé ne doit être enregistré"); },
  });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const address = app.server.address();
  assert.ok(address && typeof address === "object");
  const url = `ws://127.0.0.1:${address.port}/ws/terminal/fixture`;
  try {
    assert.deepEqual(await closeInfo(url), { code: 1008, reason: "origin non autorisée" });
    assert.deepEqual(calls, ["origin"]);
    calls.length = 0; origin = true;
    assert.deepEqual(await closeInfo(url), { code: 1008, reason: "non authentifié" });
    assert.deepEqual(calls, ["origin", "auth"]);
    calls.length = 0; authenticated = true;
    assert.deepEqual(await closeInfo(url), { code: 1008, reason: "terminal désactivé" });
    assert.deepEqual(calls, ["origin", "auth"]);
  } finally { await app.close(); }
});
