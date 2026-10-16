// Audit du 16 octobre : Entrée envoie la demande, le mode par défaut est « boby choisit »
// (jamais Projet), les états des IA sont dits en clair, le modèle choisi part avec l'envoi.
import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

let harness;
before(async () => { harness = await startHarness({ port: 8952, fixtureConnector: true }); }, { timeout: 120_000 });
after(async () => { if (harness) await harness.close(); });

const feature = (page, key, value) => page.evaluate(async ([k, v]) => (await fetch("/api/settings/features", {
  method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
  body: JSON.stringify({ key: k, value: v }),
})).json(), [key, value]);

describe("audit 2026-10-16", () => {
  it("Entrée envoie la demande en mode par défaut « boby choisit », sans fenêtre de coût", async () => {
    const { ctx, page } = await harness.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    try {
      assert.equal((await feature(page, "ui.v2.enabled", true)).ok, true);
      await page.goto(`${harness.baseUrl}/`, { waitUntil: "networkidle" });
      await page.getByRole("button", { name: /^Discuter/ }).first().click();
      const box = page.locator("textarea").first();
      await box.waitFor();
      await box.fill("Bonjour, réponds-moi");
      await box.press("Enter");
      assert.equal(await page.locator('[role="dialog"]').count(), 0, "aucune confirmation de coût en mode par défaut");
      await page.getByText("Réponse locale du fournisseur simulé.").first().waitFor({ timeout: 20_000 });
      await page.getByRole("button", { name: /Réglages avancés|boby choisit/ }).first().click();
      const mode = page.getByRole("group", { name: "Mode de session" }).getByRole("button", { pressed: true });
      assert.match(await mode.innerText(), /boby choisit/);
      assert.deepEqual(errors, []);
    } finally { await ctx.close(); }
  });

  it("Réglages : l'état d'une IA est dit en clair, plus d'étiquettes techniques", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      await feature(page, "ui.v2.enabled", true);
      await page.goto(`${harness.baseUrl}/`, { waitUntil: "networkidle" });
      await page.getByRole("button", { name: /^Réglages/ }).first().click();
      const claude = page.locator('[data-status]').filter({ hasText: "Modèle par défaut" }).first();
      await claude.waitFor();
      const text = (await page.locator("main, body").first().innerText());
      for (const technique of ["inference_tested", "failed", "inférence non testée"]) assert.ok(!text.includes(technique), technique);
      await page.getByRole("button", { name: "Tester Claude" }).click();
      await page.getByText(/Claude : (Répond|Ne répond pas)/).waitFor({ timeout: 30_000 });
    } finally { await ctx.close(); }
  });

  it("Joindre un document de l'ordinateur : le fichier est déposé, visible, retirable", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      await feature(page, "ui.v2.enabled", true);
      await page.goto(`${harness.baseUrl}/`, { waitUntil: "networkidle" });
      await page.getByRole("button", { name: /^Discuter/ }).first().click();
      await page.getByRole("button", { name: "Joindre un document depuis cet ordinateur" }).waitFor();
      await page.locator("input[type=file]").setInputFiles({ name: "devis.txt", mimeType: "text/plain", buffer: Buffer.from("Total 4200 euros\n") });
      await page.getByText("devis.txt").first().waitFor({ timeout: 15_000 });
      await page.getByRole("button", { name: "Retirer devis.txt" }).click();
      await page.getByText("devis.txt").first().waitFor({ state: "detached", timeout: 15_000 });
    } finally { await ctx.close(); }
  });
});
