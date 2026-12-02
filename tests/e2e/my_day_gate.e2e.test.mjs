// Spec 019 : « Ma journée » n'apparaît que gate `day.screen.enabled` allumée.
// DÉFAUT PRODUIT CONNU, LAISSÉ EN ÉCHEC : en v3 l'onglet est toujours dans l'Accueil, gate éteinte
// (App.tsx : « Accueil ouvre Ma journée même gate éteinte »). Ce fichier n'est pas dans test:e2e:ci
// tant que la décision n'est pas prise : soit la gate masque l'onglet (ce test passe), soit la spec change.

import { strict as assert } from "node:assert";
import { after, before, it } from "node:test";

import { startHarness } from "./harness.mjs";
import { goTo } from "./nav.mjs";

let harness;

before(async () => { harness = await startHarness({ port: 9536 }); }, { timeout: 120_000 });
after(async () => { if (harness) await harness.close(); });

it("gate éteinte : aucun onglet « Ma journée » dans l'Accueil", async () => {
  const { ctx, page } = await harness.newPage();
  try {
    await goTo(page, "Tableau de bord");
    const tab = page.getByRole("navigation", { name: "Écrans de l'espace" }).getByRole("button", { name: "Ma journée", exact: true });
    assert.equal(await tab.count(), 0, "masquée par défaut (day.screen.enabled éteint)");
  } finally {
    await ctx.close();
  }
});
