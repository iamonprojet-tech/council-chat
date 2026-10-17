import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { startHarness } from "./harness.mjs";

let harness;
before(async () => { harness = await startHarness({ port: 9533 }); }, { timeout: 120_000 });
after(async () => { await harness?.close(); });
// Fixture de calcul, pas un taux publié.
const FX = { ok: true, base: "EUR", source: "BCE", date: "2026-10-14", rates: { USD: 1.25 }, last_known: false };

test("taux : chargement distinct de succès et absence, y compris après changement de devise", async () => {
  let hold = false;
  let pending;
  const { ctx, page } = await harness.newPage({ beforeGoto: p => p.route("**/api/fx/rates", route => {
    if (hold) pending = route;
    else return route.fulfill({ json: FX });
  }) });
  try {
    hold = true;
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Réglages", exact: true }).first().click();
    await page.getByRole("navigation", { name: "Sections des réglages" }).getByRole("button", { name: "Budget", exact: true }).click();
    const note = page.locator("#boby-currency-note");
    await note.filter({ hasText: "Chargement des taux" }).waitFor({ timeout: 5000 });
    assert.doesNotMatch(await note.innerText(), /Aucun taux|Taux disponibles/);
    await pending.fulfill({ json: FX });
    await note.filter({ hasText: "Taux disponibles" }).waitFor();

    for (const [currency, status, json] of [["EUR", 200, { ok: false }], ["USD", 500, FX]]) {
      pending = undefined;
      await page.getByLabel("Afficher les montants en").selectOption(currency);
      await note.filter({ hasText: "Chargement des taux" }).waitFor();
      assert.doesNotMatch(await note.innerText(), /Aucun taux|Taux disponibles/);
      assert.equal(await page.getByText(/taux indisponible/).count(), 0);
      await pending.fulfill({ status, json });
      await note.filter({ hasText: "Aucun taux BCE disponible" }).waitFor();
    }
  } finally { await ctx.close(); }
});
