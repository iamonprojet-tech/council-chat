// Réglage « Devise d'affichage » (labo sans réseau) : sans taux, rien n'est converti ; avec des taux servis par le test,
// date BCE, choix « EUR » enregistré, gardé au rechargement, retour à la devise du fournisseur. Écrans : session 6.
import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

let harness;

before(async () => {
  harness = await startHarness({ port: 8946 });
}, { timeout: 120_000 });

after(async () => {
  if (harness) await harness.close();
});

const FX = { ok: true, base: "EUR", source: "BCE", date: "2026-10-14", rates: { USD: 1.25, CNY: 8 }, read_at: new Date().toISOString(), last_known: false };

const values = (page) => page.locator("#boby-currency option").evaluateAll((os) => os.map((o) => o.value));

describe("Réglages : devise d'affichage", () => {
  it("sans taux : rien n'est converti ; avec taux : date BCE, choix enregistré, gardé au rechargement, retour possible", async () => {
    let fx = null;
    const { ctx, page } = await harness.newPage({
      beforeGoto: (p) => p.route("**/api/fx/rates", (route) => (fx ? route.fulfill({ json: fx }) : route.continue())),
    });
    const settings = async () => {
      await page.getByRole("button", { name: "Réglages", exact: true }).first().click();
      await page.getByRole("navigation", { name: "Sections des réglages" }).getByRole("button", { name: "Budget", exact: true }).click();
    };
    const select = page.getByLabel("Afficher les montants en");
    try {
      const reply = await page.evaluate(() => fetch("/api/fx/rates", { credentials: "same-origin" }).then((r) => r.json()));
      assert.deepEqual([reply.ok, reply.billing.claude.currency], [false, "USD"], "aucun appel réseau en labo");
      await settings();
      await page.getByText("Aucun taux BCE disponible pour le moment").waitFor();
      assert.equal(await select.inputValue(), "");
      assert.deepEqual(await values(page), ["", "EUR", "USD"]);
      assert.equal(await page.locator("#boby-currency option").first().textContent(), "Devise du fournisseur");

      fx = FX;
      await page.reload({ waitUntil: "networkidle" });
      await settings();
      await page.getByText("Taux disponibles (taux BCE du 14 oct. 2026)").waitFor();
      assert.deepEqual(await values(page), ["", "CNY", "EUR", "USD"]);
      await select.focus();
      assert.equal(await page.evaluate(() => document.activeElement?.id), "boby-currency");
      const saved = page.waitForResponse((r) => r.url().endsWith("/api/settings/ui-prefs") && r.request().method() === "POST");
      await select.selectOption("EUR");
      assert.equal((await (await saved).json()).uiPrefs.currency, "EUR");

      await page.reload({ waitUntil: "networkidle" });
      await settings();
      await page.getByText("Taux disponibles (taux BCE du 14 oct. 2026)").waitFor();
      assert.equal(await select.inputValue(), "EUR");
      const back = page.waitForResponse((r) => r.url().endsWith("/api/settings/ui-prefs"));
      await select.selectOption("");
      assert.equal((await (await back).json()).uiPrefs.currency, null);
    } finally {
      await ctx.close();
    }
  });
});
