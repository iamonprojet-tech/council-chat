import { strict as assert } from "node:assert";
import { test } from "node:test";

import { renewKeys, rowState, stepFrom, stepKey } from "./a_valider_v3.ts";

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

test("renewKeys : seules les demandes state « to_renew » ; champ absent ou réponse illisible : aucune", () => {
  const day = { ok: true, to_validate: { items: [{ id: "engine_plan:m", state: "to_renew" }, { id: "agentic_run:r", state: "ready" }, { id: "question:q" }, null] } };
  assert.deepEqual([...renewKeys(day)], ["engine_plan:m"]);
  for (const bad of [null, {}, { to_validate: { items: {} } }]) assert.equal(renewKeys(bad).size, 0);
});

test("rowState : « à renouveler » distinct de « prête à approuver »", () => {
  assert.deepEqual(rowState("engine_plan", true), { label: "à renouveler", dot: "paused" });
  assert.deepEqual(rowState("agentic_run", false), { label: "prête à approuver", dot: "waiting" });
  assert.deepEqual(rowState("workflow", false), { label: "prête à approuver", dot: "waiting" });
  assert.deepEqual(rowState("question", false), { label: "à répondre", dot: "waiting" });
  assert.deepEqual(rowState("approval", false), { label: "sur Telegram", dot: "waiting" });
});
