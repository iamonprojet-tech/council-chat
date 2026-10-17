// Interface v3, jetons (vague 1.1 du plan v3), contre le vrai serveur de labo :
// le réglage `ui.v3.enabled` pose la classe `v3` sur <html> (les surcouches en
// portail lisent donc les mêmes jetons), suit le thème clair/sombre, redirige
// les anciens noms v2 vers les jetons v3, et s'éteint sans laisser de trace.

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

let harness;

before(async () => {
  harness = await startHarness({ port: 8969, fixtureConnector: true });
}, { timeout: 120_000 });

after(async () => {
  if (harness) await harness.close();
});

const setFeature = (page, key, value) => page.evaluate(async ([k, v]) => (await fetch("/api/settings/features", {
  method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
  body: JSON.stringify({ key: k, value: v }),
})).json(), [key, value]);
/** Valeur d'une variable CSS, hexadécimale en 6 chiffres majuscules (la build abrège `#FFFFFF` en `#fff`). */
const cssVar = async (page, selector, name) => {
  const v = await page.evaluate(([s, n]) => getComputedStyle(document.querySelector(s)).getPropertyValue(n).trim(), [selector, name]);
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(v);
  return (short ? `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}` : v).toUpperCase();
};

describe("interface v3 : jetons", () => {
  it("allumée : classe v3 sur <html>, thème suivi, anciens noms redirigés ; éteinte : plus rien", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      assert.equal((await setFeature(page, "ui.v2.enabled", true)).ok, true);
      assert.equal((await setFeature(page, "ui.v3.enabled", true)).ok, true);
      await page.reload({ waitUntil: "networkidle" });
      await page.waitForFunction(() => document.documentElement.classList.contains("v3"));
      assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "light");
      assert.equal(await cssVar(page, "html", "--on-accent"), "#FFFFFF");
      assert.equal(await cssVar(page, ".bclaude", "--primary"), "#B5512F", "ancien nom v2 → accent v3");
      assert.equal(await cssVar(page, ".bclaude", "--fg-muted"), "#6E6B64", "ancien nom v2 → encre 3");
      // Hors de l'application (dialogues Budget, Déconnexion) : les anciens noms suivent aussi.
      assert.equal(await cssVar(page, "html", "--fg"), "#1A1A18");
      assert.equal(await cssVar(page, "html", "--text"), "#1A1A18");

      await page.locator(".v2-sbar").getByRole("button", { name: "Passer en thème sombre" }).click();
      await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
      assert.equal(await cssVar(page, "html", "--on-accent"), "#1A120C");
      assert.equal(await cssVar(page, ".bclaude", "--primary"), "#E3825A");
      await page.locator(".v2-sbar").getByRole("button", { name: "Passer en thème clair" }).click();

      assert.equal((await setFeature(page, "ui.v3.enabled", false)).ok, true);
      await page.reload({ waitUntil: "networkidle" });
      await page.waitForSelector(".bclaude.bclaude--v2");
      await page.waitForTimeout(500);
      assert.equal(await page.evaluate(() => document.documentElement.classList.contains("v3")), false);
      assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), undefined);
      assert.equal(await cssVar(page, "html", "--on-accent"), "", "aucun jeton v3 hors de la v3");
    } finally {
      await ctx.close();
    }
  });

  it("v3 sans v2 : rien ne s'applique", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      assert.equal((await setFeature(page, "ui.v2.enabled", false)).ok, true);
      assert.equal((await setFeature(page, "ui.v3.enabled", true)).ok, true);
      await page.reload({ waitUntil: "networkidle" });
      await page.waitForSelector(".bclaude");
      await page.waitForTimeout(500);
      assert.equal(await page.evaluate(() => document.documentElement.classList.contains("v3")), false);
    } finally {
      await ctx.close();
    }
  });

  it("déconnexion : l'écran de connexion ne garde ni la classe v3 ni le thème", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      assert.equal((await setFeature(page, "ui.v2.enabled", true)).ok, true);
      assert.equal((await setFeature(page, "ui.v3.enabled", true)).ok, true);
      await page.reload({ waitUntil: "networkidle" });
      await page.waitForFunction(() => document.documentElement.classList.contains("v3"));
      await page.getByRole("button", { name: "Réglages", exact: true }).first().click();
      await page.getByRole("navigation", { name: "Sections des réglages" }).getByRole("button", { name: "Compte", exact: true }).click();
      await page.getByRole("button", { name: "Se déconnecter", exact: true }).click();
      await page.waitForFunction(() => !document.querySelector(".bclaude"));
      assert.equal(await page.evaluate(() => document.documentElement.classList.contains("v3")), false);
      assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), undefined);
    } finally {
      await ctx.close();
    }
  });
});
