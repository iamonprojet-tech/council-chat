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
    for (const key of ["ui.v2.enabled", "ui.v3.enabled"]) await post(page, "/api/settings/features", { key, value: true });
    await post(page, "/api/settings/ui-prefs", { currency: "EUR" });
    await post(page, "/api/conversations", { title: "Conversion monétaire", mode: "direct" });
    // Le train ne chiffre plus les alias : fixture avec un modèle au tarif vérifié.
    await page.evaluate(() => localStorage.setItem("boby.models", JSON.stringify({ claude: "claude-opus-5-5" })));
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(".bclaude__side").getByText("Conversion monétaire", { exact: true }).click();
    await page.waitForFunction(() => document.querySelector(".v2-route")?.getAttribute("aria-label")?.includes("Chacun répond"));
    await page.keyboard.press("ControlOrMeta+Shift+Enter");
    await page.locator(".bclaude__dock textarea").first().fill("Comparer les devis de rénovation" + " en détail".repeat(60));
    const captures = process.env.BOBY_AUDIT_CAPTURES;
    if (captures) {
      mkdirSync(captures, { recursive: true });
      for (const [width, height] of [[1440, 900], [390, 844]]) for (const theme of ["light", "dark"]) {
        await page.setViewportSize({ width, height });
        if ((await page.locator(".bclaude").evaluate(el => el.classList.contains("dark"))) !== (theme === "dark")) {
          await page.getByRole("button", { name: theme === "dark" ? "Passer en thème sombre" : "Passer en thème clair", exact: true }).click();
        }
        await page.waitForTimeout(300);
        await page.screenshot({ path: join(captures, `${theme}-${width}x${height}.png`), animations: "disabled" });
      }
    }
    const cost = page.locator(".v3-recap__cost").first();
    assert.match(await cost.innerText(), /€/, "la préférence doit convertir le composer");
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
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(".bclaude__side").getByText("Conversion monétaire", { exact: true }).click();
    await page.waitForFunction(() => document.querySelector(".v2-route")?.getAttribute("aria-label")?.includes("Chacun répond"));
    await page.keyboard.press("ControlOrMeta+Shift+Enter");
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
