// Interface v2 (réglage `ui.v2.enabled`) contre le vrai serveur de labo :
// éteinte, rien ne change ; allumée, tokens et typographie v2, réponses des IA
// en Newsreader avec leur portrait pixel, clair comme sombre.

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

let harness;

before(async () => {
  harness = await startHarness({ port: 8895, fixtureConnector: true });
}, { timeout: 120_000 });

after(async () => {
  if (harness) await harness.close();
});

async function setV2(page, value) {
  const r = await page.evaluate(async (v) => {
    const res = await fetch("/api/settings/features", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: "ui.v2.enabled", value: v }),
    });
    return res.json();
  }, value);
  assert.equal(r.ok, true, JSON.stringify(r));
}

async function openV2(opts = {}) {
  const opened = await harness.newPage(opts);
  await setV2(opened.page, true);
  await opened.page.reload({ waitUntil: "networkidle" });
  await opened.page.waitForSelector(".bclaude.bclaude--v2 .bclaude__top");
  return opened;
}

describe("interface v2", () => {
  it("éteinte par défaut : shell actuel, mêmes libellés, aucune classe v2", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      assert.equal(await page.locator(".bclaude--v2").count(), 0);
      await page.getByRole("button", { name: "Discussions", exact: true }).waitFor();
      await page.getByRole("button", { name: "Nouvelle conversation", exact: true }).waitFor();
    } finally {
      await ctx.close();
    }
  });

  it("allumée : réponse d'IA en Newsreader avec son portrait pixel, sombre v2", async () => {
    const { ctx, page } = await openV2();
    try {
      await page.getByRole("button", { name: "Nouvelle conversation", exact: true }).click();
      await page.locator(".bclaude__dock textarea").first().fill("Bonjour");
      await page.getByRole("button", { name: "Envoyer", exact: true }).click();
      await page.getByText("Réponse locale du fournisseur simulé.", { exact: true }).waitFor({ timeout: 20_000 });

      const ai = page.locator('.msg[data-author="claude"]').last();
      assert.match(await ai.locator(".msg__body").evaluate((el) => getComputedStyle(el).fontFamily), /^"?Newsreader"?/);
      assert.equal(await ai.locator(".v2-av").getAttribute("title"), "Claude");
      assert.ok((await ai.locator(".v2-av svg rect").count()) > 20, "portrait dessiné");
      assert.equal(await ai.locator(".msg__badge").isVisible(), false, "badge CLI masqué");
      const loaded = await page.evaluate(() => document.fonts.ready.then(() =>
        [...document.fonts].some((f) => f.family.replace(/"/g, "") === "Newsreader" && f.status === "loaded")));
      assert.equal(loaded, true, "Newsreader servi localement");

      const bg = () => page.locator(".bclaude").evaluate((el) => getComputedStyle(el).backgroundColor);
      assert.equal(await bg(), "rgb(250, 248, 244)");
      await page.getByRole("button", { name: "Passer en thème sombre" }).click();
      await page.waitForSelector(".bclaude--v2.dark");
      assert.equal(await bg(), "rgb(25, 23, 20)");
      const primary = await page.locator(".bclaude").evaluate((el) => getComputedStyle(el).getPropertyValue("--primary").trim());
      assert.equal(primary.toUpperCase(), "#E3825A");
      await page.getByRole("button", { name: "Passer en thème clair" }).click();
    } finally {
      await setV2(page, false);
      await ctx.close();
    }
  });
});
