import { strict as assert } from "node:assert";
import { test } from "node:test";

import { rowMeta, rowState, stepFrom, stepKey } from "./a_valider_v3.ts";

test("stepKey : J/K et flèches, jamais en saisie ni avec un modificateur", () => {
  assert.equal(stepKey("j", "BODY", false), 1);
  assert.equal(stepKey("ArrowDown", "BUTTON", false), 1);
  assert.equal(stepKey("K", "SECTION", false), -1);
  assert.equal(stepKey("ArrowUp", "BODY", false), -1);
  assert.equal(stepKey("j", "TEXTAREA", false), 0);
  assert.equal(stepKey("k", "INPUT", false), 0);
  assert.equal(stepKey("j", "BODY", true), 0);
  assert.equal(stepKey("x", "BODY", false), 0);
});

test("stepFrom : voisine, arrêtée aux bords ; la première sans choix", () => {
  const keys = ["a", "b", "c"];
  assert.equal(stepFrom(keys, "a", 1), "b");
  assert.equal(stepFrom(keys, "c", 1), "c");
  assert.equal(stepFrom(keys, "a", -1), "a");
  assert.equal(stepFrom(keys, "b", -1), "a");
  assert.equal(stepFrom(keys, null, 1), "a");
  assert.equal(stepFrom(keys, "gone", -1), "a");
  assert.equal(stepFrom([], "a", 1), null);
});

test("rowState : « à renouveler » distinct de « prête à approuver »", () => {
  assert.deepEqual(rowState("engine_plan", true), { label: "à renouveler", dot: "paused" });
  assert.deepEqual(rowState("agentic_run", false), { label: "prête à approuver", dot: "waiting" });
  assert.deepEqual(rowState("workflow", false), { label: "prête à approuver", dot: "waiting" });
  assert.deepEqual(rowState("question", false), { label: "à répondre", dot: "waiting" });
  assert.deepEqual(rowState("approval", false), { label: "sur Telegram", dot: "waiting" });
});

test("rowMeta : langue métier, sans l'état (dit une seule fois, dans la colonne d'état)", () => {
  assert.equal(rowMeta({ kind: "agentic_run", summary: "Run agentique, confirmation expirée, à renouveler" }), "Tâche autonome");
  assert.equal(rowMeta({ kind: "question", summary: "Question, 2 réponses proposées" }), "Question · 2 réponses proposées");
  assert.equal(rowMeta({ kind: "question", summary: "Question" }), "Question");
  assert.equal(rowMeta({ kind: "workflow", summary: "Workflow, étape à confirmer" }), "Procédure");
  assert.equal(rowMeta({ kind: "engine_plan", summary: "Mission, plan à renouveler" }), "Améliorer boby");
  // Un projet confié a son propre nom, distinct du plan du moteur d'amélioration.
  assert.equal(rowMeta({ kind: "mission", summary: "Projet prêt, à valider" }), "Projet confié");
});
