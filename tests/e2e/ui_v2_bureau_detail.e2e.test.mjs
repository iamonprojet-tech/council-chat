// Interface v2, écran « Le bureau » : détail d'une IA sans bouton de validation, mission relue, arrêt confirmé ou refusé, liste mémorisée, avatar du chef.
// Labo et données semées : ui_v2_bureau_lab.mjs. Aucune erreur JavaScript tolérée.

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { setupLab, goBureau, openBureau, tag, row, json } from "./ui_v2_bureau_lab.mjs";

setupLab(8899);

describe("interface v2 — Le bureau", () => {
  it("détail d'une IA : tâche, ouvrir le travail ; workflow sans IA : étapes, coût, arrêt confirmé", async () => {
    // Mission en relecture (IA enregistrée : Codex) : son run agentique est terminé, il est relu pour son détail.
    const mission = { id: "e-cache", goal: "Migrer le cache", status: "reviewing", phase: "review", agentic_run_id: "b-done", updated_at: new Date().toISOString(), agent_ids: ["codex"] };
    const { ctx, page, errors, box } = await openBureau({ before: (p) => p.route(/\/api\/engine\/runs\?scope=active/, (r) => json(r, { ok: true, runs: [mission] })) });
    try {
      // Par défaut, le détail de l'IA au travail est ouvert (dès que ses données sont lues).
      await row(page, "claude").and(page.locator("[aria-expanded='true']")).waitFor();
      const focus = page.locator(".v2-focus", { hasText: "Rédiger le devis Perrin" });
      assert.match(await focus.innerText(), /3 itérations, 7 appels d'outils/);
      await tag(page, "codex").and(page.locator("[data-status='working']")).waitFor();
      await row(page, "codex").click();
      const missionFocus = page.locator(".v2-focus", { hasText: "Migrer le cache" });
      assert.match(await missionFocus.innerText(), /Relecture croisée[\s\S]*5 itérations, 12 appels d'outils/);
      // Clic sur un personnage de la scène : son détail.
      await tag(page, "gemini").click();
      assert.equal(await row(page, "gemini").getAttribute("aria-expanded"), "true");
      assert.equal(await tag(page, "gemini").getAttribute("aria-pressed"), "true");
      await row(page, "gemini").click();
      assert.equal(await row(page, "gemini").getAttribute("aria-expanded"), "false");
      // Clic sur le canvas, sur le personnage de Claude.
      const box2 = await page.locator(".v2-office canvas").boundingBox();
      const claudeSpot = { x: 58 + 8, y: 220 + 10 };
      await page.mouse.click(box2.x + (claudeSpot.x / 528) * box2.width, box2.y + (claudeSpot.y / 368) * box2.height);
      assert.equal(await row(page, "claude").getAttribute("aria-expanded"), "true");
      // Workflow : aucune IA ne le désigne.
      const wf = page.locator(".v2-rrow--task", { hasText: "Veille des prix du chêne" });
      await wf.click();
      const wfFocus = page.locator(".v2-focus", { hasText: "Chercher les tarifs" });
      assert.match(await wfFocus.innerText(), /Comparer[\s\S]*En pause[\s\S]*Coût de la tâche 0,04\s\$/);
      assert.equal(await wfFocus.getByRole("button", { name: "Ouvrir le travail" }).count(), 0, "aucun écran ne montre un workflow en pause");
      await wfFocus.getByRole("button", { name: "Arrêter" }).click();
      await wfFocus.getByRole("button", { name: "Annuler" }).click();
      assert.equal(box.cancelled.length, 0);
      await wfFocus.getByRole("button", { name: "Arrêter" }).click();
      await wfFocus.getByRole("button", { name: "Oui, arrêter" }).click();
      await page.locator(".v2-rrow--task").waitFor({ state: "detached" });
      assert.equal(box.cancelled.length, 1);
      assert.match(box.cancelled[0], /\/api\/workflows\/wf-veille\/cancel$/);
      // Ouvrir le travail : l'écran existant.
      await row(page, "claude").click();
      await page.locator(".v2-focus").getByRole("button", { name: "Ouvrir le travail" }).click();
      await page.locator(".v2-tbar__sub", { hasText: "Runs agentiques" }).waitFor();
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });
  it("arrêt refusé : message, rien de caché", async () => {
    const { ctx, page, errors } = await openBureau({ before: async (p) => {
      await p.route(/\/api\/workflows\/[^/]+\/cancel$/, (r) => r.fulfill({ status: 500, contentType: "application/json", body: "{}" }));
    } });
    try {
      await page.locator(".v2-rrow--task").click();
      await page.getByRole("button", { name: "Arrêter" }).click();
      await page.getByRole("button", { name: "Oui, arrêter" }).click();
      await page.getByRole("alert").filter({ hasText: "L'arrêt n'a pas abouti" }).waitFor();
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });
  it("liste seule, mémorisée ; avatar du chef modifiable et mémorisé", async () => {
    const { ctx, page, errors } = await openBureau();
    try {
      await page.getByRole("button", { name: "Liste", exact: true }).click();
      assert.equal(await page.locator(".v2-office").count(), 0);
      assert.equal(await page.getByRole("button", { name: "Liste", exact: true }).getAttribute("aria-pressed"), "true");
      await page.reload({ waitUntil: "networkidle" });
      await goBureau(page, 1440);
      assert.equal(await page.locator(".v2-office").count(), 0, "vue liste mémorisée");
      await page.getByRole("button", { name: "Modifier mon avatar" }).click();
      const dialog = page.getByRole("dialog", { name: "Modifier mon avatar" });
      await dialog.getByRole("button", { name: "Bouclés longs" }).click();
      await dialog.getByRole("button", { name: "Teint 5" }).click();
      await dialog.getByRole("button", { name: "Cheveux 4" }).click();
      await dialog.getByRole("button", { name: "Haut 3" }).click();
      await dialog.getByRole("button", { name: "Sans lunettes" }).click();
      assert.equal(await dialog.getByRole("button", { name: "Avec lunettes" }).getAttribute("aria-pressed"), "true");
      await dialog.getByRole("button", { name: "Au hasard" }).click();
      await dialog.getByRole("button", { name: "Annuler" }).click();
      assert.equal(await dialog.count(), 0);
      assert.equal(await page.evaluate(() => localStorage.getItem("boby.bureau.avatar.v1")), null, "annuler n'enregistre rien");
      await page.getByRole("button", { name: "Modifier mon avatar" }).click();
      await dialog.getByRole("button", { name: "Bouclés longs" }).click();
      await dialog.getByRole("button", { name: "Enregistrer" }).click();
      assert.match(await page.evaluate(() => localStorage.getItem("boby.bureau.avatar.v1")), /"style":"curlylong"/);
      await page.getByRole("button", { name: "Scène" }).click();
      await page.getByRole("button", { name: "Vous, à votre bureau : modifier mon avatar" }).click();
      assert.equal(await dialog.getByRole("button", { name: "Bouclés longs" }).getAttribute("aria-pressed"), "true");
      await page.keyboard.press("Escape");
      assert.equal(await dialog.count(), 0);
      // Clic sur le chef dans la scène.
      const b = await page.locator(".v2-office canvas").boundingBox();
      await page.mouse.click(b.x + ((64 + 8) / 528) * b.width, b.y + ((62 + 8) / 368) * b.height);
      await dialog.waitFor();
      await page.keyboard.press("Escape");
      assert.deepEqual(errors, []);
    } finally {
      await ctx.close();
    }
  });
});
