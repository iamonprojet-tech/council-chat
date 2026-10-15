import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { ficheFacts, ficheReady, parseFiche } from "./fiche.ts";

const champ = (valeur: unknown) => ({ valeur });
const body = (over: Record<string, unknown> = {}) => ({
  ok: true,
  fiche: {
    type: "agentic_run", id: "r1", confirm_id: "c1",
    quoi: champ("Appeler l’outil fs.write, puis reprendre le run"), cible: champ(null), cout: champ(null),
    reversible: champ("Non ; outil déclaré irréversible"), prepare_par: champ("claude"), apercu: champ("{\n  \"a\": 1\n}"),
    ...over,
  },
});

describe("fiche serveur", () => {
  it("lecture validée, liée à la demande demandée", () => {
    const f = parseFiche(body(), "agentic_run:r1");
    assert.deepEqual(f, {
      type: "agentic_run", id: "r1", confirm_id: "c1", quoi: "Appeler l’outil fs.write, puis reprendre le run", cible: null, cout: null,
      reversible: "Non ; outil déclaré irréversible", prepare_par: "claude", apercu: "{\n  \"a\": 1\n}",
    });
    assert.equal(parseFiche(body(), "agentic_run:r2"), null, "fiche d'une autre demande");
    assert.equal(parseFiche({ ...body(), ok: false }, "agentic_run:r1"), null);
    assert.equal(parseFiche(null, "agentic_run:r1"), null);
    assert.equal(parseFiche(body({ cible: "texte" }), "agentic_run:r1"), null, "champ hors contrat");
    assert.equal(parseFiche(body({ cout: champ(3) }), "agentic_run:r1"), null);
    assert.equal(parseFiche(body({ confirm_id: 4 }), "agentic_run:r1"), null);
    assert.equal(parseFiche(body({ id: 4 }), "agentic_run:r1"), null);
    assert.equal(parseFiche(body({ confirm_id: null }), "agentic_run:r1")?.confirm_id, null);
  });

  it("prête seulement pour la confirmation affichée", () => {
    const f = parseFiche(body(), "agentic_run:r1");
    assert.equal(ficheReady(f, "c1"), true);
    assert.equal(ficheReady(f, "c2"), false);
    assert.equal(ficheReady(null, "c1"), false);
  });

  it("six lignes, « inconnu » visible, réversibilité avec son ton, aperçu en bloc", () => {
    const facts = ficheFacts(parseFiche(body(), "agentic_run:r1")!);
    assert.deepEqual(facts, [
      { label: "Ce qui va se passer", value: "Appeler l’outil fs.write, puis reprendre le run" },
      { label: "Cible", value: "inconnu" },
      { label: "Coût", value: "inconnu" },
      { label: "Réversible", value: "Non", detail: "Outil déclaré irréversible", tone: "irrev" },
      { label: "Préparé par", value: "claude" },
      { label: "Aperçu", value: "{\n  \"a\": 1\n}", block: true },
    ]);
    const unknown = ficheFacts(parseFiche(body({ reversible: champ(null), apercu: champ(null), quoi: champ(null), prepare_par: champ(null) }), "agentic_run:r1")!);
    assert.deepEqual(unknown.map((f) => f.value), ["inconnu", "inconnu", "inconnu", "inconnu", "inconnu", "inconnu"]);
    assert.equal(unknown[5].block, false);
  });
});
