import { test } from "node:test";
import assert from "node:assert/strict";
import { guardedFetch, isSessionLostResponse, onSessionLost } from "./session_lost.ts";

test("un 401 de l'API ramène à la connexion, pas ceux de /api/auth ni les autres codes", () => {
  assert.equal(isSessionLostResponse("/api/conversations", 401), true);
  assert.equal(isSessionLostResponse("/api/auth/login", 401), false);
  assert.equal(isSessionLostResponse("/api/auth/whoami", 401), false);
  assert.equal(isSessionLostResponse("/api/conversations", 429), false);
  assert.equal(isSessionLostResponse("/page", 401), false);
});

test("fetch enveloppé : 401 notifié, lecture simultanée partagée, écritures jamais partagées", async () => {
  let appels = 0;
  const faux = (async (input: RequestInfo | URL) => {
    appels += 1;
    await new Promise((r) => setTimeout(r, 10));
    return new Response(JSON.stringify({ n: appels }), { status: String(input).includes("perdu") ? 401 : 200 });
  }) as typeof fetch;
  const f = guardedFetch(faux);
  let perdu = 0;
  const off = onSessionLost(() => { perdu += 1; });
  const [a, b] = await Promise.all([f("/api/day"), f("/api/day")]);
  assert.equal(appels, 1, "deux lectures simultanées = une requête");
  assert.deepEqual(await a.json(), await b.json(), "chacun lit sa copie");
  await f("/api/day");
  assert.equal(appels, 2, "une fois la lecture finie, la suivante repart");
  await Promise.all([f("/api/x", { method: "POST" }), f("/api/x", { method: "POST" })]);
  assert.equal(appels, 4, "les écritures ne sont jamais fusionnées");
  assert.equal(perdu, 0);
  await f("/api/perdu");
  assert.equal(perdu, 1);
  off();
});

test("une écriture entre deux lectures empêche de fusionner la seconde avec la première", async () => {
  let appels = 0;
  const faux = (async (_i: RequestInfo | URL, init?: RequestInit) => {
    appels += 1;
    const n = appels;
    await new Promise((r) => setTimeout(r, init?.method === "POST" ? 5 : 60));
    return new Response(JSON.stringify({ n }), { status: 200 });
  }) as typeof fetch;
  const f = guardedFetch(faux);
  const avant = f("/api/liste");
  await f("/api/liste", { method: "POST" });
  const apres = f("/api/liste");
  const [a, b] = await Promise.all([avant, apres]);
  assert.notDeepEqual(await a.json(), await b.json(), "la lecture d'après l'écriture est une requête neuve");
});
