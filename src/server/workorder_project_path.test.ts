// Génération d'un work order : le dossier projet cible est exigé AVANT tout
// appel de connecteur. Sans cette garde, un work order serait produit puis
// exécuté sur un chemin vide (donc résolu depuis le cwd du serveur).

import "./test_helpers/force_test_db.ts";

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { generateWorkOrder } from "./workorder.ts";

describe("generateWorkOrder — dossier projet obligatoire", () => {
  it("refuse quand aucun dossier projet n'est fourni", async () => {
    const res = await generateWorkOrder("conv-sans-projet", {});
    assert.equal(res.ok, false);
    assert.deepEqual(res.errors, ["Dossier projet cible requis avant toute génération."]);
    // Aucun appel connecteur n'a pu avoir lieu : rien de brut n'est rendu.
    assert.equal(res.raw, undefined);
    assert.equal(res.workOrder, undefined);
  });

  it("refuse un dossier projet réduit à des espaces", async () => {
    // Le chemin est normalisé avant le test de vacuité : "   " ne doit pas
    // passer pour un dossier valide.
    const res = await generateWorkOrder("conv-projet-blanc", { projectPath: "   \t " });
    assert.equal(res.ok, false);
    assert.deepEqual(res.errors, ["Dossier projet cible requis avant toute génération."]);
  });

  it("refuse un exécutant inconnu, mais seulement APRÈS le dossier projet", async () => {
    // Ordre des gardes : sans dossier projet, l'exécutant n'est même pas lu.
    const sansProjet = await generateWorkOrder("conv-ordre", { executor: "inconnu" });
    assert.deepEqual(sansProjet.errors, ["Dossier projet cible requis avant toute génération."]);
    const avecProjet = await generateWorkOrder("conv-ordre", {
      projectPath: "/tmp/projet-inexistant-de-test",
      executor: "inconnu",
    });
    assert.deepEqual(avecProjet.errors, ["Exécutant indisponible : inconnu"]);
  });
});
