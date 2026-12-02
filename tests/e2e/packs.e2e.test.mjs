// Spec 019 — « Packs » contre le serveur de labo : masqué gate éteinte ; allumée, le pack ingénieur
// s'installe puis se désinstalle (archivage) après confirmation. PACKS_SHOT_DIR=<dossier> : captures.

import { strict as assert } from "node:assert";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";
import { expert, goTo } from "./nav.mjs";

let harness;

before(async () => {
  harness = await startHarness({ port: 8894 });
}, { timeout: 120_000 });

after(async () => {
  if (harness) await harness.close();
});

async function shot(page, name) {
  if (process.env.PACKS_SHOT_DIR) await page.screenshot({ path: join(process.env.PACKS_SHOT_DIR, name), fullPage: true });
}

describe("Packs", () => {
  it("gate éteinte : aucune entrée ; allumée : installer puis désinstaller le pack ingénieur", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      await page.getByRole("navigation", { name: "Espaces" }).getByRole("button", { name: "Bibliothèque", exact: true }).click();
      assert.equal(await page.getByRole("button", { name: "Packs", exact: true }).count(), 0, "masqué par défaut");
      const on = await page.evaluate(() => fetch("/api/settings/features", {
        method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
        body: JSON.stringify({ key: "packs.enabled", value: true }),
      }).then((r) => r.json()));
      assert.equal(on.ok, true);

      await page.reload({ waitUntil: "networkidle" });
      await goTo(page, "Packs");
      await page.getByRole("heading", { name: "Packs", level: 1 }).waitFor();
      await page.getByRole("heading", { name: /^Ingénieur/, level: 2 }).waitFor();
      await page.getByText(/^Les skills sont installées mais pas encore utilisées par les IA/).waitFor();
      await page.getByText("conditions d'utilisation pas encore vérifiées · pas encore testé par boby").first().waitFor();

      await page.getByRole("button", { name: "Installer", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Installer le pack « Ingénieur » ?" });
      await dialog.getByText("Bot proposé : Veille PR, qui reste désactivé.").waitFor();
      await shot(page, "packs-confirmation.png");
      await dialog.getByRole("button", { name: "Installer" }).click();
      await page.getByRole("status").getByText("Pack installé : 7 skills activées.").waitFor();
      await page.getByRole("button", { name: "Désinstaller", exact: true }).waitFor();
      assert.equal(await page.getByText(/^tdd : active$/).count(), 1);
      await shot(page, "packs-installe.png");

      await page.getByRole("button", { name: "Désinstaller", exact: true }).click();
      const off = page.getByRole("dialog", { name: "Désinstaller le pack « Ingénieur » ?" });
      await off.getByText(/archivées, jamais supprimées/).waitFor();
      await off.getByRole("button", { name: "Désinstaller" }).click();
      await page.getByRole("status").getByText("Pack désinstallé : 7 skills archivées.").waitFor();
      await page.getByRole("button", { name: "Installer", exact: true }).waitFor();

      await expert(page);
      await page.getByRole("button", { name: "Ouvrir Mémoire" }).click();
      await page.getByRole("heading", { name: /Savoir-faire/, level: 2 }).waitFor();
    } finally {
      await ctx.close();
    }
  });
});
