// P2 v1 — Tests de l'extraction de stance.

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { extractStance } from "./stance.ts";

describe("extractStance", () => {
  it("détecte une position POUR", () => {
    assert.equal(extractStance("Oui, je recommande cette approche, c'est judicieux."), "pour");
  });
  it("détecte une position CONTRE", () => {
    assert.equal(extractStance("Non, je déconseille : c'est risqué et dangereux."), "contre");
  });
  it("détecte une position MITIGÉE", () => {
    assert.equal(extractStance("Ça dépend du contexte ; cependant à condition de tester."), "mitige");
  });
  it("renvoie AUTRE si aucun signal", () => {
    assert.equal(extractStance("La capitale de la France est Paris."), "autre");
  });
  it("renvoie AUTRE sur entrée vide", () => {
    assert.equal(extractStance(""), "autre");
    assert.equal(extractStance("   "), "autre");
  });
  it("signaux contradictoires équilibrés → mitige", () => {
    // 1 'pour' (favorable) + 1 'contre' (déconseille) → égalité non nulle.
    assert.equal(extractStance("favorable mais je déconseille"), "mitige");
  });
});
