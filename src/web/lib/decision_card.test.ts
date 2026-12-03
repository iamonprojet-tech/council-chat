import { strict as assert } from "node:assert";
import { test } from "node:test";

import { cardKey, cardMeta, decidedLine, hourLabel, hourText, stopLine, undoRoute } from "./decision_card.ts";

test("hourLabel / decidedLine : heure réelle, minutes sur deux chiffres", () => {
  assert.equal(hourLabel(new Date(2026, 9, 15, 9, 5)), "9 h 05");
  assert.equal(decidedLine("approved", new Date(2026, 9, 15, 16, 20)), "Approuvé à 16 h 20");
});

test("undoRoute : seulement si le serveur dit cancellable: true, et la route d'arrêt du type", () => {
  const yes = { ok: true, cancellable: true, effect_started_at: null };
  assert.equal(undoRoute("agentic_run", "r 1", "approved", yes), "/api/agentic/runs/r%201/stop");
  assert.equal(undoRoute("engine_plan", "m1", "approved", yes), "/api/engine/runs/m1/stop");
  assert.equal(undoRoute("workflow", "w1", "approved", yes), "/api/workflows/w1/cancel");
  // Effet parti, champ absent (serveur sans le contrat), valeur non booléenne : pas d'« Annuler ».
  assert.equal(undoRoute("agentic_run", "r1", "approved", { cancellable: false, effect_started_at: "2026-10-15T14:20:03Z" }), null);
  assert.equal(undoRoute("agentic_run", "r1", "approved", { ok: true }), null);
  // Refus, question, courtier : rien à annuler par ce contrat.
  assert.equal(undoRoute("agentic_run", "r1", "denied", yes), null);
  assert.equal(undoRoute("question", "q1", "answered", yes), null);
});

test("cardKey : Entrée = action principale hors bouton et champ ; 1/2/3 = réponse proposée", () => {
  assert.deepEqual(cardKey("Enter", "SECTION", false, 0), { kind: "primary" });
  assert.equal(cardKey("Enter", "BUTTON", false, 0), null);
  assert.equal(cardKey("Enter", "TEXTAREA", false, 0), null);
  assert.deepEqual(cardKey("Enter", "TEXTAREA", true, 0), { kind: "primary" });
  assert.deepEqual(cardKey("1", "SECTION", false, 3), { kind: "option", index: 0 });
  assert.deepEqual(cardKey("3", "BUTTON", false, 3), { kind: "option", index: 2 });
  assert.equal(cardKey("3", "SECTION", false, 2), null);
  assert.equal(cardKey("1", "TEXTAREA", false, 3), null);
});

test("stopLine : « arrêté » seulement si le serveur le confirme ; 202 = arrêt demandé ; refus : l'accord tient", () => {
  const at = new Date(2026, 9, 15, 16, 21);
  const line = "Approuvé à 16 h 20";
  assert.equal(stopLine(line, 200, { ok: true, confirmed: true }, at), "Approuvé puis arrêté à 16 h 21");
  assert.equal(stopLine(line, 202, { ok: true, confirmed: false }, at), "Approuvé à 16 h 20 · arrêt demandé à 16 h 21");
  assert.equal(stopLine(line, 409, { ok: false, error: "déjà terminé" }, at), "Approuvé à 16 h 20 · arrêt refusé : déjà terminé");
});

test("hourText / cardMeta : heures et contexte en langue métier, sans machinerie", () => {
  assert.equal(hourText("Valable jusqu’au 16 octobre à 02:42"), "Valable jusqu’au 16 octobre à 2 h 42");
  assert.equal(hourText("14:05 puis 9:30"), "14 h 05 puis 9 h 30");
  assert.equal(cardMeta("agentic_run", "Claude", "il y a 5 min"), "Tâche autonome · par Claude, il y a 5 min");
  assert.equal(cardMeta("workflow", null, "il y a 2 h"), "Procédure · il y a 2 h");
  assert.equal(cardMeta("engine_plan", null, "hier"), "Travail de projet · hier");
});
