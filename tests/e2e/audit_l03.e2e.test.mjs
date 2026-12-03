import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startHarness } from "./harness.mjs";

let harness;
before(async () => { harness = await startHarness({ port: 9133, fixtureConnector: true }); }, { timeout: 120_000 });
after(async () => { await harness?.close(); });
// Taux synthétique du test, jamais publié comme taux réel.
const FX = { ok: true, base: "EUR", source: "BCE", date: "2026-10-14", rates: { USD: 1.25 }, last_known: false };
const post = (page, url, body) => page.evaluate(async ([url, body]) => (await fetch(url, {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
})).json(), [url, body]);

test("EUR : composer et statut convertis, origine datée consultable, repli explicite sans taux", async () => {
  let fx = FX;
  const { ctx, page } = await harness.newPage({ beforeGoto: async p => {
    await p.route("**/api/fx/rates", r => r.fulfill({ json: fx }));
    await p.route("**/api/day", async r => {
      const response = await r.fetch();
      const body = await response.json();
      body.budget = { spent_usd: 2.5, limit_usd: 25 };
      await r.fulfill({ response, json: body });
    });
  } });
  try {
    // Le repère de coût et le détail monétaire du composer sont ceux du mode Expert : le mode Simple dit « Boby s'en occupe ».
    for (const key of ["ui.v2.enabled", "ui.v3.enabled", "ui.expert.enabled"]) await post(page, "/api/settings/features", { key, value: true });
    await post(page, "/api/settings/ui-prefs", { currency: "EUR" });
    await post(page, "/api/conversations", { title: "Conversion monétaire", mode: "direct" });
    // Le train ne chiffre plus les alias : fixture avec un modèle au tarif vérifié.
    await page.evaluate(() => localStorage.setItem("boby.models", JSON.stringify({ claude: "claude-opus-5-5" })));
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(".bclaude__side").getByText("Conversion monétaire", { exact: true }).click();
    await page.waitForFunction(() => document.querySelector(".v2-route")?.getAttribute("aria-label")?.includes("Chacun répond"));
    await page.keyboard.press("ControlOrMeta+Shift+Enter");
    const prompt = "Comparer les devis de rénovation" + " en détail".repeat(60);
    await page.locator(".bclaude__dock textarea").first().fill(prompt);
    // Prix du catalogue Opus 5.5 : 4 $/M en entrée et 20 $/M en sortie. Taux BCE synthétique de la fixture.
    const expectedUsd = ((prompt.length / 4) * 4 + 700 * 20) / 1e6;
    const expectedEur = (expectedUsd / FX.rates.USD).toFixed(4).replace(".", ",");
    const captures = process.env.BOBY_AUDIT_CAPTURES;
    if (captures) mkdirSync(captures, { recursive: true });
    const visiblePrice = (amount) => page.getByText(`repère API ≈ ${amount} € · abonnement/API`).filter({ visible: true }).first();
    // Le prix converti doit être lisible, en mode Expert, sur les deux écrans.
    for (const [width, height] of [[1440, 900], [390, 844]]) {
      await page.setViewportSize({ width, height });
      const price = visiblePrice(expectedEur);
      await price.waitFor({ timeout: 5_000 });
      const bounds = await price.boundingBox();
      assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width + 1, `repère hors écran à ${width} px`);
      if (captures) for (const theme of ["light", "dark"]) {
        if ((await page.locator(".bclaude").evaluate(el => el.classList.contains("dark"))) !== (theme === "dark")) {
          await page.getByRole("button", { name: theme === "dark" ? "Passer en thème sombre" : "Passer en thème clair", exact: true }).click();
        }
        await page.screenshot({ path: join(captures, `${theme}-${width}x${height}.png`), animations: "disabled" });
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('[data-money="composer"]').filter({ hasText: /montant d'origine.*\$.*taux BCE du 14 oct. 2026/ }).waitFor();
    const status = page.locator(".v2-sbar");
    await status.getByRole("button", { name: /2,00.*€.*détail/ }).click();
    await page.getByRole("dialog").filter({ hasText: /montant d'origine 2,50.*\$.*taux BCE du 14 oct. 2026/ }).waitFor();
    await page.keyboard.press("Escape");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    fx = { ok: false };
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(".bclaude__side").getByText("Conversion monétaire", { exact: true }).click();
    await page.waitForFunction(() => document.querySelector(".v2-route")?.getAttribute("aria-label")?.includes("Chacun répond"));
    await page.keyboard.press("ControlOrMeta+Shift+Enter");
    assert.match(await page.locator(".v3-recap__cost").first().innerText(), /\$/);
    await page.locator('[data-money="composer"]').filter({ hasText: "aucun taux BCE" }).waitFor();
    await status.getByText(/taux indisponible/).first().waitFor();
    fx = { ...FX, last_known: true };
    await page.evaluate(() => localStorage.setItem("boby.models", JSON.stringify({ claude: "claude-sonnet-5-5" })));
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(".bclaude__side").getByText("Conversion monétaire", { exact: true }).click();
    await page.waitForFunction(() => document.querySelector(".v2-route")?.getAttribute("aria-label")?.includes("Chacun répond"));
    await page.keyboard.press("ControlOrMeta+Shift+Enter");
    await page.locator(".bclaude__dock textarea").first().fill(prompt);
    // Sonnet 5.5 : 2 $/M et 10 $/M. Le même taux périmé doit produire le montant annoncé.
    const expectedSonnetUsd = ((prompt.length / 4) * 2 + 700 * 10) / 1e6;
    const expectedSonnetEur = (expectedSonnetUsd / FX.rates.USD).toFixed(4).replace(".", ",");
    await visiblePrice(expectedSonnetEur).waitFor();
    await page.locator('[data-money="composer"]').filter({ hasText: "dernier taux connu" }).waitFor();
    await post(page, "/api/settings/ui-prefs", { currency: null });
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(".bclaude__side").getByText("Conversion monétaire", { exact: true }).click();
    await page.waitForFunction(() => document.querySelector(".v2-route")?.getAttribute("aria-label")?.includes("Chacun répond"));
    await page.keyboard.press("ControlOrMeta+Shift+Enter");
    assert.match(await page.locator(".v3-recap__cost").first().innerText(), /\$/);
    assert.equal(await page.locator('[data-money="composer"]').count(), 0);
  } finally { await ctx.close(); }
});
