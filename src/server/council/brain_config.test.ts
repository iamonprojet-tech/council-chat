import { test } from "node:test";
import assert from "node:assert/strict";
import { setSetting } from "../db.ts";
import { isBrainRouterEnabled, getBrainModel, getBrainTimeoutMs } from "./brain_config.ts";

test("isBrainRouterEnabled : OFF par défaut (clé != 'true')", () => {
  setSetting("brain.router.enabled", "false");
  assert.equal(isBrainRouterEnabled(), false);
  setSetting("brain.router.enabled", "nope");
  assert.equal(isBrainRouterEnabled(), false);
});

test("isBrainRouterEnabled : ON seulement si exactement 'true'", () => {
  setSetting("brain.router.enabled", "true");
  assert.equal(isBrainRouterEnabled(), true);
  setSetting("brain.router.enabled", "false"); // laisse le gate OFF
});

test("getBrainModel : valeur DB respectée (gagne sur l'env)", () => {
  setSetting("brain.router.model", "sonnet");
  assert.equal(getBrainModel(), "sonnet");
  setSetting("brain.router.model", "opus"); // reset défaut
});

test("getBrainTimeoutMs : parse + défaut 60s sur invalide", () => {
  setSetting("brain.router.timeout_ms", "30000");
  assert.equal(getBrainTimeoutMs(), 30000);
  setSetting("brain.router.timeout_ms", "abc");
  assert.equal(getBrainTimeoutMs(), 60_000);
  setSetting("brain.router.timeout_ms", "0");
  assert.equal(getBrainTimeoutMs(), 60_000);
  setSetting("brain.router.timeout_ms", "60000"); // hygiène : laisse un état propre
});
