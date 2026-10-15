// Devise d'affichage par utilisateur (x-boby-user, "bibi" par défaut) : code ISO ou null (devise du fournisseur),
// lue par GET /api/settings, écrite par POST /api/settings/ui-prefs sans toucher aux autres préférences.
import "./test_helpers/force_test_db.ts";
import { strict as assert } from "node:assert";
import { after, before, test } from "node:test";

const { buildApp, SESSION_TTL, SESSION_COOKIE } = await import("./app.ts");
const { createAuthSession, db } = await import("./db.ts");

let app: Awaited<ReturnType<typeof buildApp>>["app"];
let cookie: string;

before(async () => {
  db.prepare("DELETE FROM settings WHERE key = 'ui.prefs' OR key LIKE 'ui.currency.%'").run();
  app = (await buildApp({ port: 9961 })).app;
  await app.ready();
  cookie = `${SESSION_COOKIE}=${createAuthSession(SESSION_TTL).id}`;
});

after(async () => {
  await app.close();
});

const prefs = async (user?: string) =>
  (await app.inject({ method: "GET", url: "/api/settings", headers: { cookie, ...(user ? { "x-boby-user": user } : {}) } })).json().uiPrefs;
const post = (payload: Record<string, unknown>, user?: string) =>
  app.inject({ method: "POST", url: "/api/settings/ui-prefs", headers: { cookie, ...(user ? { "x-boby-user": user } : {}) }, payload });

test("défaut null ; choix, valeurs refusées, retour à la devise du fournisseur ; les autres préférences restent", async () => {
  assert.deepEqual(await prefs(), { showThinking: true, shareThinking: true, currency: null });
  await post({ showThinking: false });
  assert.equal((await post({ currency: "EUR" })).json().uiPrefs.currency, "EUR");
  for (const bad of ["eur", "EURO", "ABC", "XXX", 12, "", true]) await post({ currency: bad });
  assert.deepEqual(await prefs(), { showThinking: false, shareThinking: true, currency: "EUR" });
  await post({ showThinking: true });
  assert.equal((await prefs()).currency, "EUR");
  await post({ currency: null });
  assert.equal((await prefs()).currency, null);
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('ui.currency.bibi', '<b>')").run();
  assert.equal((await prefs()).currency, null);
});

test("par utilisateur : le choix de l'un ne change pas celui de l'autre ; identifiant invalide refusé", async () => {
  await post({ currency: "GBP" });
  await post({ currency: "CHF" }, "alice");
  assert.equal((await prefs()).currency, "GBP");
  assert.equal((await prefs("bibi")).currency, "GBP");
  assert.equal((await prefs("alice")).currency, "CHF");
  const bad = "x".repeat(65);
  assert.equal((await post({ currency: "JPY" }, bad)).statusCode, 400);
  assert.equal((await post({ showThinking: true }, bad)).statusCode, 200, "sans devise, l'identifiant n'est pas lu");
  assert.equal((await prefs(bad)).currency, null);
  assert.equal((await prefs()).currency, "GBP");
});
