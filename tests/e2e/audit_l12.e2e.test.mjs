import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { startHarness } from "./harness.mjs";
let harness;
before(async () => { harness = await startHarness({ port: 8982, fixtureConnector: true }); }, { timeout: 120_000 });
after(async () => { await harness?.close(); });
for (const [width, height] of [[1440, 900], [390, 844]]) for (const theme of ["light", "dark"]) {
  test(`L12 : sections, états, clavier et conservation ${width} ${theme}`, async () => {
    const { ctx, page } = await harness.newPage({ width, height, beforeGoto: (page) => page.addInitScript((theme) => localStorage.setItem("boby.claudeTheme", theme), theme) });
    page.setDefaultTimeout(4000);
    try {
      await page.evaluate((theme) => { document.documentElement.classList.add("v3"); document.documentElement.dataset.theme = theme; }, theme);
      const menu = page.getByRole("button", { name: "Ouvrir le menu" });
      if (await menu.isVisible()) await menu.click();
      const open = page.getByRole("button", { name: "Réglages", exact: true }).first();
      await open.click();
      await page.getByRole("heading", { name: "Réglages", exact: true }).waitFor();
      await page.waitForTimeout(350);
      if (process.env.L12_CAPTURES) {
        mkdirSync(process.env.L12_CAPTURES, { recursive: true });
        await page.screenshot({ path: join(process.env.L12_CAPTURES, `${process.env.L12_PHASE}-${width}-${theme}.png`) });
      }
      assert.ok(await page.locator(".settings-layout").evaluate((el) => el.getBoundingClientRect().height) > height / 2, "les réglages occupent la hauteur disponible");
      const nav = page.getByRole("navigation", { name: "Sections des réglages" });
      for (const name of ["Compte", "IA", "Notifications", "Budget", "Apparence", "Avancé"]) {
        await nav.getByRole("button", { name, exact: true }).click();
        await page.waitForFunction((name) => document.activeElement?.textContent === name, name);
      }
      await nav.getByRole("button", { name: "Budget", exact: true }).click();
      await page.getByRole("region", { name: "Réglages", exact: true }).getByRole("button", { name: "Modifier le budget quotidien" }).click();
      await page.getByRole("dialog").waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      await nav.waitFor();
      await nav.getByRole("button", { name: "Apparence", exact: true }).click();
      await page.getByLabel("Thème", { exact: true }).selectOption("dark");
      await page.waitForFunction(() => localStorage.getItem("boby.claudeTheme") === "dark");
      await page.getByLabel("Thème", { exact: true }).selectOption("light");
      await page.waitForFunction(() => localStorage.getItem("boby.claudeTheme") === "light");
      await nav.getByRole("button", { name: "Avancé", exact: true }).click();
      const input = page.getByLabel("Chemin d'un dossier à autoriser pour l'exécutant");
      await input.fill("/tmp/brouillon-conserve");
      const thinking = page.getByRole("switch", { name: "Afficher les tokens de réflexion" });
      const previous = await thinking.getAttribute("aria-checked");
      await thinking.click();
      assert.notEqual(await thinking.getAttribute("aria-checked"), previous);
      await nav.getByRole("button", { name: "IA", exact: true }).click();
      await page.getByRole("switch", { name: "Vérifier après chaque exécution" }).waitFor();
      await page.getByRole("button", { name: "Ajouter une IA" }).waitFor();
      await nav.getByRole("button", { name: "Avancé", exact: true }).click();
      assert.equal(await input.inputValue(), "/tmp/brouillon-conserve");
      assert.notEqual(await thinking.getAttribute("aria-checked"), previous);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.keyboard.press("Escape");
      await page.getByRole("heading", { name: "Réglages", exact: true }).waitFor({ state: "hidden" });
      if (width === 1440) assert.equal(await open.evaluate((el) => el === document.activeElement), true);
      else await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Ouvrir le menu");
    } finally { await ctx.close(); }
  });
}
