import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { startHarness } from "./harness.mjs";
let harness;
before(async () => { harness = await startHarness({ port: 9537, fixtureConnector: true }); }, { timeout: 120_000 });
after(async () => { await harness?.close(); });
test("train : EUR convertit le repère API sans transformer le coût non mesuré en zéro", async () => {
  const { ctx, page } = await harness.newPage({ beforeGoto: p => p.route("**/api/fx/rates", r => r.fulfill({ json: {
    ok: true, base: "EUR", source: "BCE", date: "2026-10-17", rates: { USD: 1.1 }, last_known: false,
  } })) });
  try {
    // Taux synthétique de calcul ; aucune observation BCE réelle.
    await page.evaluate(async () => {
      for (const key of ["ui.v2.enabled", "ui.v3.enabled", "ui.expert.enabled"]) await fetch("/api/settings/features", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key, value: true }) });
      await fetch("/api/settings/ui-prefs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ currency: "EUR" }) });
      await fetch("/api/conversations", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Raccordement des coûts", mode: "direct" }) });
    });
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(".bclaude__side").getByText("Raccordement des coûts", { exact: true }).click();
    await page.locator(".bclaude__dock textarea").fill("Comparer deux devis");
    const route = page.locator(".v2-route");
    assert.match(await route.getAttribute("aria-label"), /coût non mesuré/);
    assert.equal(await page.locator('[data-money="composer"]').count(), 0);
    await route.click();
    await page.getByLabel("Modèle de Claude", { exact: true }).selectOption("claude-opus-5-5");
    await page.keyboard.press("Escape");
    assert.match(await route.getAttribute("aria-label"), /repère API.*€.*abonnement\/API/);
    assert.match(await page.locator('[data-money="composer"]').innerText(), /montant d'origine.*\$.*taux BCE du 17 oct. 2026/);
    const opus = await route.getAttribute("aria-label");
    await route.click();
    await page.getByLabel("Modèle de Claude", { exact: true }).selectOption("claude-sonnet-5-5");
    await page.keyboard.press("Escape");
    const sonnet = await route.getAttribute("aria-label");
    assert.match(sonnet, /repère API.*€.*abonnement\/API/);
    assert.notEqual(opus, sonnet, "deux modèles restent distincts après conversion");
    await page.evaluate(async () => {
      await fetch("/api/settings/features", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key: "ui.v3.enabled", value: false }) });
    });
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(".v2-side").getByRole("button", { name: "Discuter", exact: true }).click();
    await page.locator(".v2-route").click();
    await page.locator(".v2-adv__mode").filter({ hasText: "Chacun répond" }).click();
    await page.keyboard.press("Escape");
    await page.locator(".v2-side").getByRole("button", { name: "Accueil", exact: true }).click();
    await page.getByRole("textbox", { name: "Nouvelle demande", exact: true }).fill("Comparer deux devis");
    const cost = page.locator(".v2h-ask__cost");
    assert.match(await cost.innerText(), /Repère API.*€.*facture inconnue.*abonnement\/API/);
    await cost.getByRole("button", { name: /détail de conversion/ }).click();
    await page.getByRole("dialog").filter({ hasText: /montant d'origine.*\$.*taux BCE du 17 oct. 2026/ }).waitFor();
  } finally { await ctx.close(); }
});
