import assert from "node:assert/strict";
import test from "node:test";
import { errorMessage } from "./api_error.ts";

test("errorMessage conserve le message d'une Error", () => {
  assert.equal(errorMessage(new Error("panne réseau")), "panne réseau");
});

test("errorMessage rend aussi un rejet non-Error lisible", () => {
  assert.equal(errorMessage("refus brut"), "refus brut");
});
