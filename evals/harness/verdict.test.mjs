// Tests des prédicats PARTAGÉS de classification (runner + gate). PURS, 0 spawn.
// Lancés par `make eval-gate-test`. Verrouillent le contrat « non mesuré » pour
// qu'aucun chemin ne fasse revenir le faux négatif (dette éval 6-juin).
import { test } from "node:test";
import assert from "node:assert/strict";
import { isInconclusive, isEligible } from "./verdict.js";

test("isInconclusive : flag explicite", () => {
  assert.equal(isInconclusive({ pass: null, inconclusive: true }), true);
});

test("isInconclusive : pass===null SANS le flag (robustesse contrat)", () => {
  assert.equal(isInconclusive({ pass: null }), true);
});

test("isInconclusive : legacy ambiguous:true (pré-3-états, pass:false) → inconclusive, pas fail", () => {
  assert.equal(isInconclusive({ pass: false, ambiguous: true }), true);
});

test("isInconclusive : verdict concluant (pass true/false) → false", () => {
  assert.equal(isInconclusive({ pass: true }), false);
  assert.equal(isInconclusive({ pass: false }), false);
  assert.equal(isInconclusive({ pass: true, ambiguous: false }), false);
});

test("isEligible : seul un verdict mesuré (ni skip ni inconclusive) est éligible", () => {
  assert.equal(isEligible({ pass: true }), true);
  assert.equal(isEligible({ pass: false }), true);
  assert.equal(isEligible({ pass: true, skipped: true }), false);
  assert.equal(isEligible({ pass: null }), false);
  assert.equal(isEligible({ pass: false, ambiguous: true }), false);
  assert.equal(isEligible({ pass: null, inconclusive: true }), false);
});
