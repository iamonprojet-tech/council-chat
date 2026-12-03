import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { startHarness } from "./harness.mjs";
import { expert } from "./nav.mjs";
let harness;
before(async () => { harness = await startHarness({ port: 9535, fixtureConnector: true }); }, { timeout: 120_000 });
after(async () => { await harness?.close(); });
const ouvrirAccueil = async (page) => {
  await page.evaluate(async () => {
    for (const key of ["ui.v2.enabled", "ui.v3.enabled"]) await fetch("/api/settings/features", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key, value: true }) });
  });
  await page.reload({ waitUntil: "networkidle" });
  await page.getByRole("navigation", { name: "Espaces" }).getByRole("button", { name: "Accueil", exact: true }).click();
};
test("Accueil, mode Simple : la pastille dit « Boby s'en occupe », le coût non mesuré reste annoncé, l’envoi part sans confirmation", async () => {
  const { ctx, page } = await harness.newPage();
  try {
    await ouvrirAccueil(page);
    const composer = page.locator(".v3-home-ask");
    assert.equal(await composer.locator(".v2-route").getAttribute("aria-label"), "Boby s'en occupe, options");
    assert.match(await composer.locator(".v3-mobile-cost").textContent(), /coût non mesuré/);
    await composer.locator("textarea").fill("Comparer les devis");
    await composer.getByRole("button", { name: "Envoyer", exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[role="dialog"]') || document.body.textContent.includes("Réponse locale du fournisseur simulé."));
    assert.equal(await page.getByRole("dialog", { name: "Confirmer le coût estimé" }).count(), 0);
    await page.getByText("Réponse locale du fournisseur simulé.", { exact: true }).first().waitFor();
    assert.equal(await page.locator(".bclaude__dock textarea").first().isVisible(), true);
  } finally { await ctx.close(); }
});
test("Accueil, mode Expert : l’équipe disponible en mode Boby envoie sans confirmation de coût non mesuré", async () => {
  const { ctx, page } = await harness.newPage();
  try {
    await ouvrirAccueil(page);
    // Le récapitulatif de route et de coût n'est montré qu'en mode Expert.
    await expert(page);
    const composer = page.locator(".v3-home-ask");
    assert.match(await composer.locator(".v2-route").getAttribute("aria-label"), /boby choisit/i);
    assert.match(await composer.locator(".v2-route").getAttribute("aria-label"), /coût non mesuré/);
    await composer.locator("textarea").fill("Comparer les devis");
    await composer.getByRole("button", { name: "Envoyer", exact: true }).click();
    await page.waitForFunction(() => document.querySelector('[role="dialog"]') || document.body.textContent.includes("Réponse locale du fournisseur simulé."));
    assert.equal(await page.getByRole("dialog", { name: "Confirmer le coût estimé" }).count(), 0);
    await page.getByText("Réponse locale du fournisseur simulé.", { exact: true }).first().waitFor();
    assert.equal(await page.locator(".bclaude__dock textarea").first().isVisible(), true);
  } finally { await ctx.close(); }
});
