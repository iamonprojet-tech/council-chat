// Tests pour auth_guards.ts (AH3 lockout bruteforce).

import { strict as assert } from "node:assert";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { AUTH_GUARDS_CONFIG, createLoginFailureTracker } from "./auth_guards.ts";

describe("createLoginFailureTracker", () => {
  let now = 0;
  let origDateNow: typeof Date.now;

  beforeEach(() => {
    now = 1_000_000;
    origDateNow = Date.now;
    Date.now = () => now;
  });

  afterEach(() => {
    Date.now = origDateNow;
    mock.restoreAll();
  });

  it("seuil non atteint → pas locked", () => {
    const t = createLoginFailureTracker();
    for (let i = 0; i < AUTH_GUARDS_CONFIG.FAIL_THRESHOLD - 1; i++) {
      const r = t.recordFailure("1.2.3.4");
      assert.equal(r.locked, false);
      assert.equal(r.justLocked, false);
    }
    assert.equal(t.isLocked("1.2.3.4"), false);
  });

  it("seuil atteint → locked + justLocked: true une seule fois", () => {
    const t = createLoginFailureTracker();
    let lastResult;
    for (let i = 0; i < AUTH_GUARDS_CONFIG.FAIL_THRESHOLD; i++) {
      lastResult = t.recordFailure("1.2.3.4");
    }
    assert.equal(lastResult!.locked, true);
    assert.equal(lastResult!.justLocked, true);
    assert.equal(t.isLocked("1.2.3.4"), true);

    // Tentative supplémentaire pendant le lockout
    const again = t.recordFailure("1.2.3.4");
    assert.equal(again.locked, true);
    assert.equal(again.justLocked, false, "ne re-déclenche pas l'event audit");
  });

  it("retryAfterMs ≈ LOCKOUT_MS au moment du lock", () => {
    const t = createLoginFailureTracker();
    for (let i = 0; i < AUTH_GUARDS_CONFIG.FAIL_THRESHOLD; i++) {
      t.recordFailure("1.2.3.4");
    }
    const remaining = t.retryAfterMs("1.2.3.4");
    assert.equal(remaining, AUTH_GUARDS_CONFIG.LOCKOUT_MS);
  });

  it("échecs hors fenêtre 60s ne comptent plus", () => {
    const t = createLoginFailureTracker();
    for (let i = 0; i < AUTH_GUARDS_CONFIG.FAIL_THRESHOLD - 1; i++) {
      t.recordFailure("1.2.3.4");
    }
    // Avance > FAIL_WINDOW_MS
    now += AUTH_GUARDS_CONFIG.FAIL_WINDOW_MS + 1;
    const r = t.recordFailure("1.2.3.4");
    assert.equal(r.locked, false);
    assert.equal(r.failuresInWindow, 1, "compteur reset après expiration fenêtre");
  });

  it("après LOCKOUT_MS, isLocked redevient false", () => {
    const t = createLoginFailureTracker();
    for (let i = 0; i < AUTH_GUARDS_CONFIG.FAIL_THRESHOLD; i++) {
      t.recordFailure("1.2.3.4");
    }
    assert.equal(t.isLocked("1.2.3.4"), true);
    now += AUTH_GUARDS_CONFIG.LOCKOUT_MS + 1;
    assert.equal(t.isLocked("1.2.3.4"), false);
  });

  it("recordSuccess reset l'IP", () => {
    const t = createLoginFailureTracker();
    for (let i = 0; i < AUTH_GUARDS_CONFIG.FAIL_THRESHOLD - 1; i++) {
      t.recordFailure("1.2.3.4");
    }
    t.recordSuccess("1.2.3.4");
    const r = t.recordFailure("1.2.3.4");
    assert.equal(r.locked, false);
    assert.equal(r.failuresInWindow, 1);
  });

  it("isolation par IP : 1.1.1.1 locked ne bloque pas 2.2.2.2", () => {
    const t = createLoginFailureTracker();
    for (let i = 0; i < AUTH_GUARDS_CONFIG.FAIL_THRESHOLD; i++) {
      t.recordFailure("1.1.1.1");
    }
    assert.equal(t.isLocked("1.1.1.1"), true);
    assert.equal(t.isLocked("2.2.2.2"), false);
  });

  it("prune supprime les IPs sans activité récente", () => {
    const t = createLoginFailureTracker();
    t.recordFailure("1.1.1.1");
    now += AUTH_GUARDS_CONFIG.FAIL_WINDOW_MS + 1;
    t.prune();
    // Après prune, l'IP est oubliée — premier échec post-prune doit redonner 1
    const r = t.recordFailure("1.1.1.1");
    assert.equal(r.failuresInWindow, 1);
  });

  it("re-lockout possible après expiration + nouveau seuil", () => {
    const t = createLoginFailureTracker();
    for (let i = 0; i < AUTH_GUARDS_CONFIG.FAIL_THRESHOLD; i++) {
      t.recordFailure("1.2.3.4");
    }
    assert.equal(t.isLocked("1.2.3.4"), true);
    now += AUTH_GUARDS_CONFIG.LOCKOUT_MS + 1;
    assert.equal(t.isLocked("1.2.3.4"), false);
    let r;
    for (let i = 0; i < AUTH_GUARDS_CONFIG.FAIL_THRESHOLD; i++) {
      r = t.recordFailure("1.2.3.4");
    }
    assert.equal(r!.locked, true);
    assert.equal(r!.justLocked, true, "nouveau lockout déclenche un nouvel event");
  });
});
