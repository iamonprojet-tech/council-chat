import { strict as assert } from "node:assert";
import { test } from "node:test";

import { cardKey, decidedLine, hourLabel, undoRoute } from "./decision_card.ts";

test("hourLabel / decidedLine : heure réelle, minutes sur deux chiffres", () => {
  assert.equal(hourLabel(new Date(2026, 9, 15, 16, 20)), "16 h 20");
  assert.equal(hourLabel(new Date(2026, 9, 15, 9, 5)), "9 h 05");
  assert.equal(decidedLine("approved", new Date(2026, 9, 15, 16, 20)), "Approuvé à 16 h 20");
  assert.equal(decidedLine("denied", new Date(2026, 9, 15, 0, 0)), "Refusé à 0 h 00");
  assert.equal(decidedLine("answered", new Date(2026, 9, 15, 23, 59)), "Répondu à 23 h 59");
});

test("undoRoute : seulement si le serveur dit cancellable: true, et la route d'arrêt du type", () => {
  const yes = { ok: true, cancellable: true, effect_started_at: null };
  assert.equal(undoRoute("agentic_run", "r 1", "approved", yes), "/api/agentic/runs/r%201/stop");
  assert.equal(undoRoute("engine_plan", "m1", "approved", yes), "/api/engine/runs/m1/stop");
  assert.equal(undoRoute("workflow", "w1", "approved", yes), "/api/workflows/w1/cancel");
  // Effet parti, champ absent (serveur sans le contrat), valeur non booléenne : pas d'« Annuler ».
  assert.equal(undoRoute("agentic_run", "r1", "approved", { cancellable: false, effect_started_at: "2026-10-15T14:20:03Z" }), null);
  assert.equal(undoRoute("agentic_run", "r1", "approved", { ok: true }), null);
  assert.equal(undoRoute("agentic_run", "r1", "approved", { cancellable: "true" }), null);
  assert.equal(undoRoute("agentic_run", "r1", "approved", null), null);
  // Refus, question, courtier : rien à annuler par ce contrat.
  assert.equal(undoRoute("agentic_run", "r1", "denied", yes), null);
  assert.equal(undoRoute("question", "q1", "answered", yes), null);
  assert.equal(undoRoute("broker", "b1", "approved", yes), null);
});

test("cardKey : Entrée = action principale hors bouton et champ ; 1/2/3 = réponse proposée", () => {
  assert.deepEqual(cardKey("Enter", "SECTION", false, 0), { kind: "primary" });
  assert.equal(cardKey("Enter", "BUTTON", false, 0), null);
  assert.equal(cardKey("Enter", "A", false, 0), null);
  assert.equal(cardKey("Enter", "TEXTAREA", false, 0), null);
  assert.deepEqual(cardKey("Enter", "TEXTAREA", true, 0), { kind: "primary" });
  assert.deepEqual(cardKey("1", "SECTION", false, 3), { kind: "option", index: 0 });
  assert.deepEqual(cardKey("3", "BUTTON", false, 3), { kind: "option", index: 2 });
  assert.equal(cardKey("3", "SECTION", false, 2), null);
  assert.equal(cardKey("4", "SECTION", false, 5), null);
  assert.equal(cardKey("1", "TEXTAREA", false, 3), null);
  assert.equal(cardKey("1", "SECTION", true, 3), null);
});
