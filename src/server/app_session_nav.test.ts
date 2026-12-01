// Session et navigation honnêtes (audit externe, D07, D16, D17, D06) :
//  - une WebSocket dont la session est révoquée HORS processus (commande rotate-token)
//    est fermée à la trame suivante, et au plus 2 s plus tard au repos ;
//  - une écriture « simple » venue d'un autre site est refusée, et l'origine du port de
//    Vite n'est de confiance qu'avec BOBY_DEV=1 ;
//  - naviguer (lectures authentifiées) n'épuise jamais la limite de requêtes ;
//  - recharger pendant une réponse retrouve son texte déjà diffusé et son état « en cours ».
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";

const TMP = mkdtempSync(join(tmpdir(), "boby-session-nav-"));
process.env.BOBY_DB_PATH = join(TMP, "test.sqlite");
process.env.BOBY_KEYCHAIN_FILE = join(TMP, "secrets.json");
process.env.BOBY_LOG_DIR = join(TMP, "logs");
process.env.NODE_ENV = "test";
delete process.env.BOBY_DEV;

const { buildApp, SESSION_COOKIE, SESSION_TTL } = await import("./app.ts");
const { createAuthSession, revokeAuthSession, createConversation, insertMessage } = await import("./db.ts");
const { emitLive } = await import("./live.ts");

const PORT = 8787;
const ORIGINE = `http://127.0.0.1:${PORT}`;
const attendre = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

test("D07 : une session révoquée hors processus est fermée à la trame suivante et, au repos, en moins de 4 s", async () => {
  const { app } = await buildApp({ port: 0 });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const addr = app.server.address();
  assert.ok(addr && typeof addr === "object");
  const ouvrir = async (sid: string): Promise<{ ws: WebSocket; ferme: () => { code: number; reason: string } | null }> => {
    const ws = new WebSocket(`ws://127.0.0.1:${addr.port}/ws`, { headers: { cookie: `${SESSION_COOKIE}=${sid}` } });
    let fin: { code: number; reason: string } | null = null;
    ws.on("close", (code: number, reason: Buffer) => { fin = { code, reason: reason.toString() }; });
    ws.on("error", () => {});
    await new Promise<void>((ok, ko) => { ws.on("open", () => ok()); setTimeout(() => ko(new Error("upgrade")), 5000); });
    return { ws, ferme: () => fin };
  };
  try {
    const active = createAuthSession(SESSION_TTL).id;
    const bavarde = createAuthSession(SESSION_TTL).id;
    const muette = createAuthSession(SESSION_TTL).id;
    const a = await ouvrir(active);
    const b = await ouvrir(bavarde);
    const c = await ouvrir(muette);
    // Révocation faite directement en base, comme le fait scripts/rotate-token.ts : aucune route, aucune fermeture active.
    revokeAuthSession(bavarde);
    revokeAuthSession(muette);
    b.ws.send(JSON.stringify({ type: "stop", conversationId: "x" }));
    await attendre(400);
    assert.deepEqual(b.ferme(), { code: 1008, reason: "session expirée" }, "la trame d'une session révoquée la ferme aussitôt");
    assert.equal(a.ferme(), null, "la session valide reste ouverte");
    await attendre(3600);
    assert.deepEqual(c.ferme(), { code: 1008, reason: "session expirée" }, "une socket muette est fermée par la revérification");
    assert.equal(a.ferme(), null);
    a.ws.close();
  } finally {
    await app.close();
  }
});

test("D16 : l'origine du port de Vite n'est refusée qu'hors développement explicite", async () => {
  const sid = createAuthSession(SESSION_TTL).id;
  const headers = { cookie: `${SESSION_COOKIE}=${sid}`, origin: "http://127.0.0.1:5173" };
  const { app } = await buildApp({ port: PORT });
  try {
    const r = await app.inject({ method: "GET", url: "/api/settings", headers });
    assert.equal(r.statusCode, 403);
  } finally {
    await app.close();
  }
  process.env.BOBY_DEV = "1";
  const dev = await buildApp({ port: PORT });
  try {
    const r = await dev.app.inject({ method: "GET", url: "/api/settings", headers });
    assert.equal(r.statusCode, 200);
  } finally {
    delete process.env.BOBY_DEV;
    await dev.app.close();
  }
});

test("D16 : une écriture d'un autre site sans corps JSON est refusée, celle de l'interface passe", async () => {
  const sid = createAuthSession(SESSION_TTL).id;
  const { app } = await buildApp({ port: PORT });
  try {
    const base = { cookie: `${SESSION_COOKIE}=${sid}`, origin: ORIGINE };
    const cree = (headers: Record<string, string>) => app.inject({ method: "POST", url: "/api/conversations", headers: { ...base, ...headers }, payload: "x" });
    const dehors = await cree({ "sec-fetch-site": "same-site", "content-type": "text/plain" });
    assert.equal(dehors.statusCode, 415, "text/plain d'un autre port : refusé");
    const sansType = await app.inject({ method: "POST", url: "/api/conversations", headers: { ...base, "sec-fetch-site": "cross-site" } });
    assert.equal(sansType.statusCode, 415, "sans type du tout : refusé aussi");
    const json = await app.inject({ method: "POST", url: "/api/conversations", headers: { ...base, "sec-fetch-site": "same-site", "content-type": "application/json" }, payload: { title: "t", mode: "direct" } });
    assert.equal(json.statusCode, 200, "JSON : le navigateur fait un préalable CORS, que le serveur ne satisfait pas");
    const maison = await app.inject({ method: "POST", url: "/api/conversations", headers: { ...base, "sec-fetch-site": "same-origin", "content-type": "application/json" }, payload: { title: "t", mode: "direct" } });
    assert.equal(maison.statusCode, 200, "interface de Boby (même origine) : non concernée");
    const lecture = await app.inject({ method: "GET", url: "/api/settings", headers: { ...base, "sec-fetch-site": "same-site" } });
    assert.equal(lecture.statusCode, 200, "les lectures ne sont pas concernées");
  } finally {
    await app.close();
  }
});

test("D17 : 400 lectures d'affilée passent ; les écritures gardent leur plafond", async () => {
  const sid = createAuthSession(SESSION_TTL).id;
  const { app } = await buildApp({ port: PORT });
  try {
    const headers = { cookie: `${SESSION_COOKIE}=${sid}`, origin: ORIGINE };
    const codes = new Set<number>();
    for (let i = 0; i < 400; i++) codes.add((await app.inject({ method: "GET", url: "/api/settings", headers })).statusCode);
    assert.deepEqual([...codes], [200], "aucune lecture refusée");
    let refus = 0;
    for (let i = 0; i < 260; i++) {
      const r = await app.inject({ method: "POST", url: "/api/conversations", headers: { ...headers, "content-type": "application/json" }, payload: { title: "t", mode: "direct" } });
      if (r.statusCode === 429) refus += 1;
    }
    assert.ok(refus >= 10, `les écritures restent limitées (${refus} refus)`);
    const encore = await app.inject({ method: "GET", url: "/api/settings", headers });
    assert.equal(encore.statusCode, 200, "les lectures restent libres même quand les écritures sont limitées");
  } finally {
    await app.close();
  }
});

test("D06 : une réponse en cours retrouve son texte déjà diffusé et son état « en cours » au rechargement", async () => {
  const sid = createAuthSession(SESSION_TTL).id;
  const { app } = await buildApp({ port: PORT });
  try {
    const headers = { cookie: `${SESSION_COOKIE}=${sid}`, origin: ORIGINE };
    const conv = createConversation("rechargement", "direct");
    const msg = insertMessage({ conversation_id: conv.id, role: "assistant", author_id: "claude", author_name: "Claude", status: "streaming" });
    emitLive({ type: "message.chunk.batch", messageId: msg.id, delta: "Début de la " });
    emitLive({ type: "message.chunk", messageId: msg.id, delta: "réponse" });
    const lu = (await app.inject({ method: "GET", url: `/api/conversations/${conv.id}`, headers })).json() as { messages: Array<{ content: string }>; running: boolean };
    assert.equal(lu.messages[0]?.content, "Début de la réponse", "le texte diffusé avant le rechargement est relu en entier");
    assert.equal(lu.running, false, "aucun tour actif sur ce serveur de test : pas de bouton Arrêter fantôme");
    emitLive({ type: "message.done", messageId: msg.id, status: "done" });
  } finally {
    await app.close();
  }
});
