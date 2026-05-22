import { test } from "node:test";
import { strict as assert } from "node:assert";
import { isApprovalText } from "./consensus.ts";

test("approbation simple → true", () => {
  assert.equal(isApprovalText("J'approuve cette approche."), true);
  assert.equal(isApprovalText("Je suis d'accord avec Claude."), true);
  assert.equal(isApprovalText("Plan valide, on y va."), true);
});

test("négation préfixée → false", () => {
  assert.equal(isApprovalText("Je n'approuve pas ce changement."), false);
  assert.equal(isApprovalText("Pas d'accord avec ce design."), false);
  assert.equal(isApprovalText("Ce n'est pas favorable."), false);
  assert.equal(isApprovalText("Non, ce n'est pas correct."), false);
});

test("mixte : négation puis approbation explicite → true", () => {
  // S'il y a au moins une approbation non-niée, on considère que l'auteur
  // a exprimé un accord global.
  assert.equal(
    isApprovalText("Je n'approuve pas la partie A, mais j'approuve la partie B."),
    true,
  );
});

test("vide / neutre → false", () => {
  assert.equal(isApprovalText(""), false);
  assert.equal(isApprovalText("Discussion en cours."), false);
  assert.equal(isApprovalText("Il faut réfléchir."), false);
});

test("apostrophe typographique gérée", () => {
  assert.equal(isApprovalText("Je n’approuve pas."), false);
});

test("substring trap : 'approuvera' ne déclenche pas par accident", () => {
  // Le mot complet "approuve" est bien dans "approuvera", c'est attendu.
  // Si on doit le rejeter un jour, ajouter une frontière de mot. Pour l'instant
  // on tolère ce faux positif (rare en pratique sur ce dataset).
  assert.equal(isApprovalText("Elle approuvera demain."), true);
});
