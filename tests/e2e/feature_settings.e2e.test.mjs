// Spec 021 — section « Fonctions » des Réglages contre le vrai serveur de labo :
// un réglage essentiel bascule directement, un réglage avancé passe par une
// confirmation (Annuler n'écrit rien, Allumer écrit).

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

let harness;

before(async () => {
  harness = await startHarness({ port: 8881 });
}, { timeout: 120_000 });

after(async () => {
  if (harness) await harness.close();
});

async function serverState(page, key) {
  return page.evaluate(async (k) => {
    const r = await fetch("/api/settings/features", { credentials: "same-origin" });
    const j = await r.json();
    return j.features.find((f) => f.key === k).enabled;
  }, key);
}

describe("Réglages — Fonctions", () => {
  it("bascule un réglage essentiel et confirme un réglage avancé", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      await page.getByRole("button", { name: "Réglages", exact: true }).click();
      await page.getByRole("navigation", { name: "Sections des réglages" }).getByRole("button", { name: "Avancé", exact: true }).click();
      const fast = page.getByRole("switch", { name: "Conseil rapide", exact: true });
      await fast.waitFor();
      assert.equal(await fast.getAttribute("aria-checked"), "false");
      await fast.click();
      await page.getByRole("switch", { name: "Conseil rapide", exact: true, checked: true }).waitFor();
      assert.equal(await serverState(page, "council.fast_pool.enabled"), true);

      await page.getByText("Sans effet tant que « Mode Projet (plusieurs IA) » est éteint.").first().waitFor();
      const engine = page.getByRole("switch", { name: "Mode Projet (plusieurs IA)", exact: true });
      await engine.click();
      const dialog = page.getByRole("dialog", { name: "Allumer « Mode Projet (plusieurs IA) » ?" });
      await dialog.waitFor();
      await dialog.getByRole("button", { name: "Annuler" }).click();
      assert.equal(await dialog.count(), 0);
      assert.equal(await serverState(page, "engine.enabled"), false);

      await engine.click();
      await dialog.getByRole("button", { name: "Allumer" }).click();
      await page.getByRole("switch", { name: "Mode Projet (plusieurs IA)", exact: true, checked: true }).waitFor();
      assert.equal(await serverState(page, "engine.enabled"), true);
      assert.equal(await page.getByText("Sans effet tant que « Mode Projet (plusieurs IA) » est éteint.").count(), 0);

      await page.getByRole("switch", { name: "Surveillance autonome", exact: true }).click();
      const daemon = page.getByRole("dialog", { name: "Allumer « Surveillance autonome » ?" });
      await daemon.getByText("Prend effet au prochain redémarrage de boby.").waitFor();
      await daemon.getByRole("button", { name: "Allumer" }).click();
      await page.getByText("Redémarre boby pour appliquer ce changement.").waitFor();
    } finally {
      await ctx.close();
    }
  });

  it("tiroir historique : Échap ferme la confirmation, pas le tiroir (finding Codex P2)", async () => {
    const { ctx, page } = await harness.newPage({ path: "/?ui=legacy", readySelector: ".cc-shell" });
    try {
      await page.getByRole("button", { name: "Paramètres", exact: true }).click();
      const drawer = page.getByRole("dialog", { name: "Réglages" });
      await drawer.waitFor({ timeout: 20_000 });
      await drawer.getByRole("navigation", { name: "Sections des réglages" }).getByRole("button", { name: "Avancé", exact: true }).click();
      await drawer.getByRole("switch", { name: "Mode cyber", exact: true }).click();
      const confirm = page.getByRole("dialog", { name: "Allumer « Mode cyber » ?" });
      await confirm.getByRole("button", { name: "Annuler" }).waitFor();
      await page.waitForFunction(() => document.activeElement?.closest(".boby-dialog") !== null);
      await page.keyboard.press("Tab");
      assert.equal(await page.evaluate(() => document.activeElement?.closest(".boby-dialog") !== null), true,
        "Tab reste dans la confirmation");
      await page.keyboard.press("Escape");
      assert.equal(await confirm.count(), 0);
      assert.equal(await drawer.count(), 1, "le tiroir reste ouvert");
      assert.equal(await serverState(page, "cyber_mode.enabled"), false);
      await page.keyboard.press("Escape");
      assert.equal(await drawer.count(), 0, "un second Échap ferme le tiroir");
    } finally {
      await ctx.close();
    }
  });
});
