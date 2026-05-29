// P2 v1 — Tests du routing par intention.

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { routeIntent } from "./intent_router.ts";

describe("routeIntent", () => {
  it("planification → boss", () => {
    assert.equal(routeIntent("Conçois un plan / roadmap pour le projet X").mode, "boss");
  });
  it("comparaison/décision → debate", () => {
    assert.equal(routeIntent("Faut-il choisir Postgres ou SQLite ? compare").mode, "debate");
  });
  it("exploration → discussion", () => {
    assert.equal(routeIntent("Brainstorm des idées pour le naming").mode, "discussion");
  });
  it("action → direct", () => {
    assert.equal(routeIntent("Envoie un message Telegram et commit le fix").mode, "direct");
  });
  it("pas de signal → direct par défaut, confidence 0", () => {
    const r = routeIntent("Bonjour");
    assert.equal(r.mode, "direct");
    assert.equal(r.confidence, 0);
  });
  it("confidence croît avec le nombre de mots-clés (borné à 1)", () => {
    const r = routeIntent("compare, versus, faut-il, lequel, décide");
    assert.ok(r.confidence > 0 && r.confidence <= 1);
  });
});
