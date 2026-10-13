// Nettoyage du 13 octobre 2026 : preuves navigateur contre le vrai serveur de
// laboratoire (SQLite jetable). Arrêt d'urgence de l'autonomie depuis le
// cockpit.

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

let harness;

before(async () => {
  harness = await startHarness({ port: 8874 });
}, { timeout: 180_000 });

after(async () => {
  if (harness) await harness.close();
});

async function haltedOnServer(page) {
  return page.evaluate(async () => (await (await fetch("/api/autonomy/status")).json()).halted);
}

describe("arrêt d'urgence de l'autonomie", () => {
  it("demande confirmation, pose puis lève le kill switch serveur", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      const stop = page.getByRole("button", { name: "Arrêt d'urgence de l'autonomie" });
      await stop.waitFor({ timeout: 20_000 });

      // Annuler ne pose rien.
      await stop.click();
      const dialog = page.getByRole("dialog", { name: "Arrêt d'urgence ?" });
      await dialog.waitFor();
      await dialog.getByRole("button", { name: "Annuler" }).click();
      assert.equal(await dialog.count(), 0);
      assert.equal(await haltedOnServer(page), false);

      // Confirmer pose le halt côté serveur.
      await stop.click();
      await dialog.getByRole("button", { name: "Tout arrêter" }).click();
      await dialog.waitFor({ state: "detached" });
      assert.equal(await haltedOnServer(page), true);
      const resume = page.getByRole("button", { name: "Autonomie suspendue — lever l'arrêt d'urgence" });
      assert.equal(await resume.getAttribute("aria-pressed"), "true");

      // L'état survit au rechargement : il vient du serveur.
      await page.reload({ waitUntil: "networkidle" });
      await resume.waitFor({ timeout: 20_000 });

      // Lever l'arrêt exige aussi une confirmation.
      await resume.click();
      const lift = page.getByRole("dialog", { name: "Lever l'arrêt d'urgence ?" });
      await lift.getByRole("button", { name: "Lever l'arrêt" }).click();
      await lift.waitFor({ state: "detached" });
      assert.equal(await haltedOnServer(page), false);
      await stop.waitFor();
    } finally {
      await ctx.close();
    }
  });

  it("affiche l'échec serveur dans le dialogue sans fermer", async () => {
    const { ctx, page } = await harness.newPage({
      beforeGoto: async (target) => {
        await target.route("**/api/autonomy/halt", (route) =>
          route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "panne simulée" }) }));
      },
    });
    try {
      await page.getByRole("button", { name: "Arrêt d'urgence de l'autonomie" }).click();
      const dialog = page.getByRole("dialog", { name: "Arrêt d'urgence ?" });
      await dialog.getByRole("button", { name: "Tout arrêter" }).click();
      await dialog.getByRole("alert").filter({ hasText: "panne simulée" }).waitFor();
      assert.equal(await haltedOnServer(page), false);
    } finally {
      await ctx.close();
    }
  });
});
