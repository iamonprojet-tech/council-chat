// Bug login : si onLogin throw (réseau), LoginScreen restait busy à jamais
// et n'affichait aucune erreur. Et pour token_expired, l'UI montrait le code
// machine au lieu du message humain du serveur.

import { strict as assert } from "node:assert";
import { test } from "node:test";
import { runLoginAttempt } from "./login_attempt.ts";

test("succès → ok:true", async () => {
  const r = await runLoginAttempt(async () => ({ ok: true }), "tok");
  assert.deepEqual(r, { ok: true });
});

test("échec serveur → affiche error", async () => {
  const r = await runLoginAttempt(
    async () => ({ ok: false, error: "Clé d'accès refusée" }),
    "bad",
  );
  assert.equal(r.ok, false);
  assert.equal(r.error, "Clé d'accès refusée");
});

test("token expiré → préfère message humain au code machine", async () => {
  const r = await runLoginAttempt(
    async () => ({
      ok: false,
      error: "token_expired",
      message: "Token expiré (âge 31j > 30j). Sur le serveur : `npm run rotate-token`.",
    }),
    "old",
  );
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /rotate-token/);
  assert.doesNotMatch(r.error ?? "", /^token_expired$/);
});

test("réseau coupé (throw) → ne propage pas, message explicite", async () => {
  const r = await runLoginAttempt(async () => {
    throw new TypeError("fetch failed");
  }, "tok");
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /réseau|serveur/i);
});

test("réponse vide → fallback Clé d'accès refusée", async () => {
  const r = await runLoginAttempt(async () => ({}), "tok");
  assert.equal(r.ok, false);
  assert.equal(r.error, "Clé d'accès refusée");
});

test("429 lockout → affiche le message serveur", async () => {
  const r = await runLoginAttempt(
    async () => ({
      ok: false,
      error: "Trop d'échecs récents, IP temporairement bloquée.",
    }),
    "tok",
  );
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /bloquée/i);
});
