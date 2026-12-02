import { strict as assert } from "node:assert";
import { test } from "node:test";
import { STOP_GUARD_MS, isDoubleClickStop } from "./stop_guard.ts";

test("le second clic d'un double clic (80 à 300 ms) n'arrête rien, un arrêt volontaire plus tard si", () => {
  for (const ms of [80, 150, 300]) assert.equal(isDoubleClickStop(1000, 1000 + ms), true);
  assert.equal(isDoubleClickStop(1000, 1000 + STOP_GUARD_MS), false);
  assert.equal(isDoubleClickStop(1000, 4000), false);
  assert.equal(isDoubleClickStop(1000, 1450, 2), true, "double clic lent : le navigateur compte 2 clics");
  assert.equal(isDoubleClickStop(1000, 1450, 1), false);
  assert.equal(isDoubleClickStop(0, 50), false, "envoi par Entrée : Arrêter n'est jamais retenu");
});
