import { test } from "node:test";
import assert from "node:assert/strict";
import { routeAndRun } from "./route_and_run.ts";
import type { Emit } from "../protocol.ts";

const noEmit: Emit = () => {};

function spies() {
  let answer = 0;
  let act = 0;
  return {
    runAnswer: async () => { answer++; },
    runAct: async () => { act++; },
    get answer() { return answer; },
    get act() { return act; },
  };
}

test("routeAndRun : requête d'ACTION → runAct (si canAct)", async () => {
  const s = spies();
  const r = await routeAndRun({
    text: "crée un fichier config.json et commit",
    emit: noEmit, canAct: true, runAnswer: s.runAnswer, runAct: s.runAct,
  });
  assert.equal(r.kind, "act");
  assert.equal(s.act, 1);
  assert.equal(s.answer, 0);
});

test("routeAndRun : QUESTION → runAnswer", async () => {
  const s = spies();
  const r = await routeAndRun({
    text: "c'est quoi la différence entre SQLite et Postgres ?",
    emit: noEmit, canAct: true, runAnswer: s.runAnswer, runAct: s.runAct,
  });
  assert.equal(r.kind, "answer");
  assert.equal(s.answer, 1);
  assert.equal(s.act, 0);
});

test("routeAndRun : ACTION mais moteur indisponible → fallback runAnswer", async () => {
  const s = spies();
  const r = await routeAndRun({
    text: "déploie le site",
    emit: noEmit, canAct: false, runAnswer: s.runAnswer, runAct: s.runAct,
  });
  assert.equal(r.kind, "answer"); // ajusté car canAct=false
  assert.equal(s.answer, 1);
  assert.equal(s.act, 0);
});
