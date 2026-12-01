// Régression : la WebSocket survivait à la révocation de la session.
//
// `isAuthed` n'est évalué qu'à l'upgrade (/ws, app.ts) ; le handler `message`
// ne revérifie jamais, et ni /api/auth/logout ni /api/auth/sessions/revoke ne
// fermaient les sockets ouvertes. Mesuré le 2026-08-21 : après révocation, le
// même cookie renvoyait 401 en HTTP tandis que la WebSocket restait OUVERTE,
// continuait de recevoir tout le flux de `broadcast` — qui ne filtre par aucune
// session — et traitait encore les commandes entrantes.
//
// On teste sur une vraie socket : app.inject ne fait pas d'upgrade WebSocket.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { ptyDisponible } from "./test_helpers/pty_disponible.ts";

const TMP = mkdtempSync(join(tmpdir(), "boby-ws-revoke-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
process.env.BOBY_KEYCHAIN_FILE = join(TMP, "secrets.json");
process.env.NODE_ENV = "test";
// /ws/terminal a le même défaut que /ws : sans ce drapeau les routes ne sont
// même pas enregistrées et le test passerait à vide.
process.env.BOBY_TERMINAL_ENABLED = "1";

const { buildApp, SESSION_COOKIE, SESSION_TTL } = await import("./app.ts");
const { createAuthSession, getAuthSession, isAuthSessionActive, listActiveAuthSessions } =
  await import("./db.ts");

interface Etat {
  ferme: boolean;
  code: number;
  reason: string;
}

/** Ouvre une WS authentifiée et expose son état de fermeture. */
async function ouvrir(base: string, sid: string): Promise<{ etat: Etat; fermer: () => void }> {
  const ws = new WebSocket(`${base}/ws`, { headers: { cookie: `${SESSION_COOKIE}=${sid}` } });
  const etat: Etat = { ferme: false, code: 0, reason: "" };
  ws.on("close", (code: number, reason: Buffer) => {
    etat.ferme = true;
    etat.code = code;
    etat.reason = reason.toString();
  });
  ws.on("error", () => { /* le close suit */ });
  await new Promise<void>((resolve, reject) => {
    ws.on("open", () => resolve());
    ws.on("close", () => reject(new Error("socket refusée à l'upgrade")));
    setTimeout(() => reject(new Error("upgrade WebSocket sans réponse")), 8000);
  });
  return { etat, fermer: () => { try { ws.close(); } catch { /* déjà fermée */ } } };
}

const attendre = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

for (const cas of [
  { nom: "logout", url: "/api/auth/logout", corps: undefined as unknown },
  { nom: "révocation", url: "/api/auth/sessions/revoke", corps: {} },
]) {
  test(`${cas.nom} ferme la WebSocket de la session, et elle seule`, async () => {
    const { app } = await buildApp({ port: 0 });
    await app.listen({ port: 0, host: "127.0.0.1" });
    const addr = app.server.address();
    assert.ok(addr && typeof addr === "object", "adresse d'écoute attendue");
    const base = `ws://127.0.0.1:${addr.port}`;

    const visee = createAuthSession(SESSION_TTL).id;
    const temoin = createAuthSession(SESSION_TTL).id;
    const a = await ouvrir(base, visee);
    const b = await ouvrir(base, temoin);
    try {
      assert.equal(a.etat.ferme, false, "socket visée ouverte avant révocation");
      assert.equal(b.etat.ferme, false, "socket témoin ouverte avant révocation");

      const avecCorps = cas.corps !== undefined;
      const res = await app.inject({
        method: "POST",
        url: cas.url,
        headers: avecCorps
          ? { cookie: `${SESSION_COOKIE}=${visee}`, "content-type": "application/json" }
          : { cookie: `${SESSION_COOKIE}=${visee}` },
        ...(avecCorps ? { payload: { idPrefix: visee.slice(0, 12) } } : {}),
      });
      assert.equal(res.statusCode, 200, res.body);
      await attendre(500);

      assert.equal(a.etat.ferme, true, "la WebSocket de la session révoquée doit être fermée");
      assert.equal(a.etat.code, 1008);
      assert.equal(a.etat.reason, "session révoquée");
      // Contrôle indispensable : fermer TOUTES les sockets ferait passer un
      // oracle naïf tout en déconnectant les sessions légitimes.
      assert.equal(b.etat.ferme, false, "une autre session ne doit pas être déconnectée");
    } finally {
      a.fermer();
      b.fermer();
      await app.close();
    }
  });
}

// Le filet périodique du heartbeat ne doit PAS prolonger la session qu'il
// contrôle. getAuthSession fait glisser expires_at de 12 h à chaque appel :
// l'utiliser toutes les 25 s maintiendrait toute socket ouverte vivante à
// l'infini, donc le filet censé faire respecter l'expiration l'annulerait.
test("le contrôle périodique ne fait pas glisser le TTL de la session", async () => {
  const sid = createAuthSession(SESSION_TTL).id;
  const avant = listActiveAuthSessions().find((x) => x.id === sid)?.expires_at;
  assert.ok(avant, "session créée");

  assert.equal(isAuthSessionActive(sid), true);
  const apresControle = listActiveAuthSessions().find((x) => x.id === sid)?.expires_at;
  assert.equal(apresControle, avant, "le contrôle périodique a prolongé la session");

  // Témoin : c'est bien getAuthSession qui prolonge — sans lui le test ne
  // prouverait rien sur la différence entre les deux lectures.
  await new Promise((r) => setTimeout(r, 1100));
  getAuthSession(sid, SESSION_TTL);
  const apresGet = listActiveAuthSessions().find((x) => x.id === sid)?.expires_at;
  assert.notEqual(apresGet, avant, "témoin : getAuthSession doit, lui, prolonger");
});

// /ws/terminal est une SECONDE WebSocket qui ne vérifie la session qu'à
// l'upgrade. La fermer aussi, sinon la révocation reste contournable : il
// suffit d'ouvrir un terminal au lieu du canal principal.
test("la révocation ferme aussi la WebSocket du terminal", ptyDisponible(), async () => {
  const { app } = await buildApp({ port: 0 });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const addr = app.server.address();
  assert.ok(addr && typeof addr === "object", "adresse d'écoute attendue");
  const sid = createAuthSession(SESSION_TTL).id;

  const cree = await app.inject({
    method: "POST",
    url: "/api/terminal/sessions",
    headers: { cookie: `${SESSION_COOKIE}=${sid}`, "content-type": "application/json" },
    payload: {},
  });
  assert.equal(cree.statusCode, 201, `route terminal non atteinte : ${cree.body}`);
  const sessionId = (cree.json() as { id?: string; sessionId?: string }).id
    ?? (cree.json() as { sessionId?: string }).sessionId;
  assert.ok(sessionId, `identifiant de session terminal absent : ${cree.body}`);

  const ws = new WebSocket(`ws://127.0.0.1:${addr.port}/ws/terminal/${sessionId}`, {
    headers: { cookie: `${SESSION_COOKIE}=${sid}` },
  });
  const etat = { ferme: false, code: 0 };
  ws.on("close", (code: number) => { etat.ferme = true; etat.code = code; });
  ws.on("error", () => { /* le close suit */ });
  await new Promise<void>((resolve, reject) => {
    ws.on("open", () => resolve());
    ws.on("close", () => reject(new Error("socket terminal refusée à l'upgrade")));
    setTimeout(() => reject(new Error("upgrade terminal sans réponse")), 8000);
  });
  try {
    assert.equal(etat.ferme, false, "socket terminal ouverte avant révocation");
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/sessions/revoke",
      headers: { cookie: `${SESSION_COOKIE}=${sid}`, "content-type": "application/json" },
      payload: { idPrefix: sid.slice(0, 12) },
    });
    assert.equal(res.statusCode, 200, res.body);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(etat.ferme, true, "la WebSocket du terminal survit à la révocation");
    assert.equal(etat.code, 1008);
  } finally {
    try { ws.close(); } catch { /* déjà fermée */ }
    await app.close();
  }
});

// Une trame reçue sur /ws/terminal après une révocation faite hors processus (rotate-token)
// ne doit rien envoyer au shell : fermeture immédiate, sans attendre le balayage de 2 s.
test("une trame du terminal est refusée dès que la session est révoquée en base", ptyDisponible(), async () => {
  const { app } = await buildApp({ port: 0 });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const addr = app.server.address();
  assert.ok(addr && typeof addr === "object");
  const sid = createAuthSession(SESSION_TTL).id;
  const cree = await app.inject({
    method: "POST", url: "/api/terminal/sessions",
    headers: { cookie: `${SESSION_COOKIE}=${sid}`, "content-type": "application/json" }, payload: {},
  });
  const j = cree.json() as { id?: string; sessionId?: string };
  const ws = new WebSocket(`ws://127.0.0.1:${addr.port}/ws/terminal/${j.id ?? j.sessionId}`, {
    headers: { cookie: `${SESSION_COOKIE}=${sid}` },
  });
  const etat = { ferme: false, code: 0 };
  ws.on("close", (code: number) => { etat.ferme = true; etat.code = code; });
  ws.on("error", () => { /* le close suit */ });
  await new Promise<void>((resolve, reject) => {
    ws.on("open", () => resolve());
    setTimeout(() => reject(new Error("upgrade terminal sans réponse")), 8000);
  });
  try {
    (await import("./db.ts")).revokeAuthSession(sid);
    ws.send(JSON.stringify({ type: "input", data: "x" }));
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(etat.ferme, true, "trame acceptée après révocation");
    assert.equal(etat.code, 1008);
  } finally {
    try { ws.close(); } catch { /* déjà fermée */ }
    await app.close();
  }
});
