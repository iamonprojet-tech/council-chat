// Tests du kill-switch global d'autonomie. force_test_db en TOUT PREMIER import
// (ESM hoisting) → un run ad-hoc sans BOBY_DB_PATH n'écrit jamais en prod.
import "../test_helpers/force_test_db.ts";

import { strict as assert } from "node:assert";
import { beforeEach, describe, it } from "node:test";

const { isAutonomyHalted, setAutonomyHalt, assertAutonomyNotHalted, AutonomyHaltedError } =
  await import("./halt.ts");
const { getSetting, setSetting, listAuditEvents } = await import("../db.ts");

describe("autonomy halt — kill-switch global", () => {
  beforeEach(() => {
    // État de départ déterministe : autonomie autorisée.
    setAutonomyHalt(false, "test-setup");
  });

  it("défaut OFF : isAutonomyHalted() false quand le flag est levé", () => {
    setAutonomyHalt(false, "test");
    assert.equal(isAutonomyHalted(), false);
    assert.equal(getSetting("autonomy.halt"), "0");
  });

  it("setAutonomyHalt(true) pose le flag et écrit '1'", () => {
    setAutonomyHalt(true, "test");
    assert.equal(isAutonomyHalted(), true);
    assert.equal(getSetting("autonomy.halt"), "1");
  });

  it("lève le flag → autonomie de nouveau autorisée", () => {
    setAutonomyHalt(true, "test");
    setAutonomyHalt(false, "test");
    assert.equal(isAutonomyHalted(), false);
  });

  it("'true' (legacy) est aussi interprété comme halt actif", () => {
    // Valeur posée à la main (compat) : "true" doit valoir halt actif.
    setSetting("autonomy.halt", "true");
    assert.equal(isAutonomyHalted(), true);
  });

  it("chaque pose/levée est auditée (kind autonomy.halt, payload.halted, actor)", () => {
    setAutonomyHalt(true, "bibi");
    const events = listAuditEvents(50).filter((e) => e.kind === "autonomy.halt");
    assert.ok(events.length >= 1, "au moins un event autonomy.halt");
    const last = events[0]!; // listAuditEvents = ordre décroissant (plus récent d'abord)
    assert.equal((last.payload as { halted?: boolean }).halted, true);
    assert.equal(last.actor, "bibi");
  });

  it("assertAutonomyNotHalted throw AutonomyHaltedError quand halt posé", () => {
    setAutonomyHalt(true, "test");
    assert.throws(
      () => assertAutonomyNotHalted("contexte-de-test"),
      (err: unknown) => {
        assert.ok(err instanceof AutonomyHaltedError);
        assert.match((err as Error).message, /autonomy\.halt/);
        assert.match((err as Error).message, /contexte-de-test/);
        return true;
      },
    );
  });

  it("assertAutonomyNotHalted no-op quand autonomie autorisée", () => {
    setAutonomyHalt(false, "test");
    assert.doesNotThrow(() => assertAutonomyNotHalted("ok"));
  });
});
