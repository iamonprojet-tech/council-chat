// Tests des prédicats PARTAGÉS de classification (runner + gate). PURS, 0 spawn.
// Lancés par `make eval-gate-test`. Verrouillent le contrat « non mesuré » pour
// qu'aucun chemin ne fasse revenir le faux négatif (dette éval 6-juin).
import { test } from "node:test";
import assert from "node:assert/strict";
import { isInconclusive, isInconclusiveExecutor, isEligible } from "./verdict.js";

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

test("isInconclusiveExecutor : flag dédié (sortie infra tronquée/crash) ; rien d'autre", () => {
  assert.equal(isInconclusiveExecutor({ inconclusive_executor: true }), true);
  assert.equal(isInconclusiveExecutor({ inconclusive_executor: false }), false);
  // Un inconclusive JUGE (quorum/égalité) n'est PAS un inconclusive executor.
  assert.equal(isInconclusiveExecutor({ pass: null, inconclusive: true }), false);
  assert.equal(isInconclusiveExecutor({ pass: true }), false);
});

test("isEligible : seul un verdict mesuré (ni skip ni inconclusive juge/executor) est éligible", () => {
  assert.equal(isEligible({ pass: true }), true);
  assert.equal(isEligible({ pass: false }), true);
  assert.equal(isEligible({ pass: true, skipped: true }), false);
  assert.equal(isEligible({ pass: null }), false);
  assert.equal(isEligible({ pass: false, ambiguous: true }), false);
  assert.equal(isEligible({ pass: null, inconclusive: true }), false);
  // inconclusive executor exclu de l'éligible (même s'il porte aussi pass:null/inconclusive:true).
  assert.equal(isEligible({ pass: null, inconclusive: true, inconclusive_executor: true }), false);
});
