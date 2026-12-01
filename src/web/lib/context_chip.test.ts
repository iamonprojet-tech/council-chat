import { strict as assert } from "node:assert";
import { it } from "node:test";
import { contextName } from "./context_chip.ts";

it("contextName : dernier segment, barre finale et séparateurs Windows compris", () => {
  assert.equal(contextName("/home/vous/chantier-garnier"), "chantier-garnier");
  assert.equal(contextName("/home/vous/chantier-garnier/"), "chantier-garnier");
  assert.equal(contextName("C:\\Projets\\site"), "site");
  assert.equal(contextName("/"), "/");
});
