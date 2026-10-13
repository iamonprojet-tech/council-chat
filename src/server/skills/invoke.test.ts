// Spec 009 — extraction des jetons `$nom` et contexte d'invocation d'un tour.
import assert from "node:assert/strict";
import { test } from "node:test";

import { currentSkillInvocations, extractSkillTokens, runWithSkillInvocations } from "./invoke.ts";

test("extrait `$nom` en début, milieu et fin de message", () => {
  assert.deepEqual(extractSkillTokens("$deploy sur le vps"), ["deploy"]);
  assert.deepEqual(extractSkillTokens("fais $deploy maintenant"), ["deploy"]);
  assert.deepEqual(extractSkillTokens("fais le $deploy"), ["deploy"]);
  assert.deepEqual(extractSkillTokens("a\n$review-pr\nb"), ["review-pr"]);
});

test("au plus 3 jetons, dédoublonnés, dans l'ordre d'apparition", () => {
  assert.deepEqual(extractSkillTokens("$a $b $a $c $d"), ["a", "b", "c"]);
});

test("`prix$`, `$5`, `$100`, un `$` isolé et une majuscule ne sont pas appariés", () => {
  assert.deepEqual(extractSkillTokens("le prix$ monte"), []);
  assert.deepEqual(extractSkillTokens("ça coûte $5 ou $100"), []);
  assert.deepEqual(extractSkillTokens("un $ isolé"), []);
  assert.deepEqual(extractSkillTokens("$Deploy"), []);
  assert.deepEqual(extractSkillTokens("mot$deploy collé"), []);
  assert.deepEqual(extractSkillTokens("$deploy, virgule"), []);
  assert.deepEqual(extractSkillTokens(""), []);
});

test("un jeton de 64 caractères passe, 65 est ignoré", () => {
  const ok = "a".repeat(64);
  assert.deepEqual(extractSkillTokens(`$${ok}`), [ok]);
  assert.deepEqual(extractSkillTokens(`$${"a".repeat(65)}`), []);
});

test("runWithSkillInvocations expose les jetons du texte utilisateur au reste du tour", async () => {
  assert.equal(currentSkillInvocations(), undefined);
  await runWithSkillInvocations("fais $deploy et $review-pr", async () => {
    await Promise.resolve();
    const store = currentSkillInvocations();
    assert.deepEqual(store?.tokens, ["deploy", "review-pr"]);
    assert.equal(store?.counted.size, 0);
  });
  assert.equal(currentSkillInvocations(), undefined);
});
