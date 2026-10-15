import { strict as assert } from "node:assert";
import { test } from "node:test";

import { UNKNOWN_COST_CONFIRM, previewAsk, type AskSettings } from "./home_ask.ts";
import { describeEngineTarget, describeEstimate, estimateTurnCost } from "./turn_estimate.ts";

const direct: AskSettings = { mode: "direct", participantIds: ["claude"], maxRounds: 2, projectName: null };

test("previewAsk : sous le seuil, coût affiché et envoi au premier Entrée", () => {
  assert.deepEqual(previewAsk("  Comparer trois devis  ", direct), { cost: "coût estimé : environ 0,01\u00a0$", confirm: null });
});

test("previewAsk : au-delà du seuil, la phrase du composer", () => {
  const s: AskSettings = { ...direct, mode: "discussion", maxRounds: 10 };
  const estimate = estimateTurnCost({ mode: "discussion", participantIds: ["claude"], maxRounds: 10, promptChars: 5, historyChars: 0 });
  assert.deepEqual(previewAsk("Salut", s), { cost: "coût estimé : environ 0,11\u00a0$", confirm: describeEstimate(estimate, "discussion") });
});

test("previewAsk : le mode Projet confirme toujours, avec sa cible", () => {
  const p = previewAsk("Refaire le site", { ...direct, mode: "projet", projectName: "Garnier" });
  assert.match(p.confirm ?? "", /^La planification du projet/);
  assert.ok(p.confirm?.endsWith(describeEngineTarget("Garnier")));
});

test("previewAsk : sans IA connue, coût inconnu et confirmation obligatoire", () => {
  assert.deepEqual(previewAsk("Salut", { ...direct, participantIds: [] }), { cost: "coût estimé : inconnu", confirm: UNKNOWN_COST_CONFIRM });
});
