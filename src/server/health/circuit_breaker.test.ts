// PR-V099 Phase 2 — Tests circuit breaker (audit Gemini recommandation).
//
// Couverture :
//   - Transitions closed → open (3 échecs) → half_open (cooldown écoulé)
//   - Réouverture half_open → open avec cooldown doublé
//   - Fermeture half_open → closed après 2 succès consécutifs
//   - Anti-thundering-herd : 1 seul probe autorisé en half_open

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  canCall,
  recordFailure,
  recordSuccess,
  getBreakerState,
  resetBreaker,
  releaseProbeInFlight,
  _resetAllForTest,
  _setOpenedAtForTest,
} from "./circuit_breaker.ts";

const ID = "test_connector";

/** Force breaker en half_open en bypassant le timing du cooldown.
 *  Méthode : ouvrir le breaker (3 fails), backdate openedAt loin dans le
 *  passé, appeler canCall qui détecte cooldown écoulé → half_open + probeInFlight=true. */
function forceHalfOpen(id: string): void {
  recordFailure(id, new Error("forced 1"));
  recordFailure(id, new Error("forced 2"));
  recordFailure(id, new Error("forced 3"));
  // backdate à 1h dans le passé pour garantir que le cooldown est écoulé
  _setOpenedAtForTest(id, Date.now() - 3_600_000);
  canCall(id); // transition open → half_open
}

test("breaker démarre en closed", () => {
  _resetAllForTest();
  assert.equal(canCall(ID), true);
  const s = getBreakerState(ID);
  assert.equal(s.state, "closed");
  assert.equal(s.consecutiveFailures, 0);
});

test("3 échecs consécutifs → open", () => {
  _resetAllForTest();
  recordFailure(ID, new Error("fail 1"));
  assert.equal(getBreakerState(ID).state, "closed");
  recordFailure(ID, new Error("fail 2"));
  assert.equal(getBreakerState(ID).state, "closed");
  recordFailure(ID, new Error("fail 3"));
  assert.equal(getBreakerState(ID).state, "open");
  // canCall renvoie false tant que cooldown actif
  assert.equal(canCall(ID), false);
});

test("succès reset le compteur de failures", () => {
  _resetAllForTest();
  recordFailure(ID, new Error("a"));
  recordFailure(ID, new Error("b"));
  recordSuccess(ID);
  recordFailure(ID, new Error("c"));
  // 2 fails initiaux → succès → fail = 1 → toujours closed
  assert.equal(getBreakerState(ID).state, "closed");
  assert.equal(getBreakerState(ID).consecutiveFailures, 1);
});

test("resetBreaker remet à zéro depuis open", () => {
  _resetAllForTest();
  recordFailure(ID, new Error("a"));
  recordFailure(ID, new Error("b"));
  recordFailure(ID, new Error("c"));
  assert.equal(getBreakerState(ID).state, "open");
  resetBreaker(ID);
  assert.equal(getBreakerState(ID).state, "closed");
  assert.equal(canCall(ID), true);
});

test("anti-thundering-herd : 1 seul probe en half_open", () => {
  _resetAllForTest();
  forceHalfOpen(ID);
  // Le 1er canCall qui a fait la transition a déjà pris le probe.
  // Les appels concurrents doivent renvoyer false.
  assert.equal(getBreakerState(ID).state, "half_open");
  assert.equal(canCall(ID), false, "concurrent probe doit être refusé");
  assert.equal(canCall(ID), false, "encore refusé");
});

test("recordSuccess en half_open : 1er succès garde half_open, 2e ferme", () => {
  _resetAllForTest();
  forceHalfOpen(ID);
  recordSuccess(ID); // 1er succès en half_open
  assert.equal(getBreakerState(ID).state, "half_open");
  // Le probe est libéré, un nouveau peut prendre
  assert.equal(canCall(ID), true);
  recordSuccess(ID); // 2e succès → closed
  assert.equal(getBreakerState(ID).state, "closed");
});

test("recordFailure en half_open ré-ouvre avec cooldown doublé", () => {
  _resetAllForTest();
  forceHalfOpen(ID);
  const before = getBreakerState(ID);
  assert.equal(before.state, "half_open");
  recordFailure(ID, new Error("probe failed"));
  const after = getBreakerState(ID);
  assert.equal(after.state, "open");
  // cooldown doublé : 30s → 60s
  assert.equal(after.cooldownRemainingMs > 30_000, true, "cooldown doit être >30s (doublé)");
});

test("releaseProbeInFlight libère sans toucher au state", () => {
  _resetAllForTest();
  forceHalfOpen(ID);
  assert.equal(getBreakerState(ID).state, "half_open");
  assert.equal(canCall(ID), false); // probe pris
  releaseProbeInFlight(ID);
  assert.equal(getBreakerState(ID).state, "half_open"); // state inchangé
  assert.equal(canCall(ID), true); // probe re-dispo
});
