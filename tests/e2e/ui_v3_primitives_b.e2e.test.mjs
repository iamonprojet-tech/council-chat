// Primitives v3, partie B (vague 1.2b), sur la page d'échantillons `/?echantillons` :
// menu au clavier et retour du focus, infobulle au focus clavier seulement,
// confirm() (Entrée confirme, Échap annule, échec affiché dialogue ouvert).

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

let harness;
before(async () => { harness = await startHarness({ port: 8976 }); }, { timeout: 120_000 });
after(async () => { if (harness) await harness.close(); });

const box = (locator) => locator.evaluate((e) => {
  const r = e.getBoundingClientRect();
  return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, radius: getComputedStyle(e).borderTopLeftRadius, padding: getComputedStyle(e).paddingTop };
});
const activeName = (page) => page.evaluate(() => document.activeElement?.textContent ?? "");
// Radix rend le focus au tick suivant le retrait de la surcouche : on l'attend.
const focusReturnsTo = (page, name) => page.waitForFunction((n) => document.activeElement?.textContent === n, name, { timeout: 2000 });
// Entrées des surcouches (fondu + échelle 98 %) : on mesure une fois finies.
const settle = (page) => page.waitForFunction(() => !document.getAnimations().some((a) => ["v3-pop-in", "v3-fade-in"].includes(a.animationName)));
describe("interface v3 : primitives, partie B", () => {
  it("menu, infobulle et confirm() au clavier", async () => {
    const { ctx, page } = await harness.newPage({ path: "/?echantillons", readySelector: "[data-echantillons]" });
    try {
      // Menu : ouvert au clavier, éléments de 30 px, Échap rend le focus au déclencheur.
      const actions = page.getByRole("button", { name: "Actions", exact: true });
      await actions.focus();
      await page.keyboard.press("Enter");
      const menu = page.getByRole("menu");
      await menu.waitFor();
      await settle(page);
      const surface = await box(menu);
      assert.deepEqual([surface.radius, surface.padding], ["8px", "4px"]);
      const items = await menu.getByRole("menuitem").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
      assert.deepEqual(items, [30, 30, 30]);
      await menu.getByRole("menuitem", { name: /^Renommer/ }).and(page.locator(":focus")).waitFor();
      await page.keyboard.press("ArrowDown");
      await menu.getByRole("menuitem", { name: "Archiver", exact: true }).and(page.locator(":focus")).waitFor();
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "detached" });
      await focusReturnsTo(page, "Actions");

      // Infobulle : rien au focus donné après un clic, la bulle au focus clavier.
      const tip = page.locator('[data-slot="tip"]:not([data-state="closed"])');
      await page.mouse.click(4, 4);
      await page.getByRole("button", { name: "Fermer", exact: true }).focus();
      await page.waitForTimeout(400);
      assert.equal(await tip.count(), 0, "pas d'infobulle sans clavier");
      await page.keyboard.press("Tab");
      await tip.waitFor();
      await settle(page);
      assert.match(await tip.textContent(), /^Nouvelle discussion/);
      assert.equal((await box(tip)).radius, "4px");

      // Un menu fermé par Échap rend le focus à son bouton-icône sans rouvrir l'infobulle.
      await page.getByRole("button", { name: "Plus d'actions" }).focus();
      await page.keyboard.press("Enter");
      await page.getByRole("menu").getByRole("menuitem", { name: "Archiver", exact: true }).and(page.locator(":focus")).waitFor();
      await page.keyboard.press("Escape");
      await page.getByRole("menu").waitFor({ state: "detached" });
      await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Plus d'actions", null, { timeout: 2000 });
      await page.waitForTimeout(400);
      assert.equal(await tip.count(), 0, "pas d'infobulle après Échap");
      // Revenir au même bouton par tabulation doit rouvrir son infobulle.
      await page.keyboard.press("Tab");
      await page.keyboard.press("Shift+Tab");
      await tip.filter({ hasText: "Plus d'actions" }).waitFor();

      // Écran bas : le dialogue tient dans la fenêtre et défile.
      await page.setViewportSize({ width: 1440, height: 180 });
      await page.getByRole("button", { name: "Renommer", exact: true }).click();
      await settle(page);
      const petit = await page.getByRole("dialog").evaluate((e) => {
        const r = e.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, scrolls: e.scrollHeight > e.clientHeight && getComputedStyle(e).overflowY === "auto" };
      });
      assert.ok(petit.top >= 0 && petit.bottom <= 180 && petit.scrolls, `dialogue hors écran ${JSON.stringify(petit)}`);
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "detached" });
      await page.setViewportSize({ width: 1440, height: 900 });

      // Une infobulle ouverte dans un dialogue passe au-dessus de son voile.
      await page.getByRole("button", { name: "Renommer", exact: true }).click();
      await page.getByRole("dialog").waitFor();
      await page.keyboard.press("Shift+Tab");
      await tip.waitFor();
      await settle(page);
      assert.match(await tip.textContent(), /^Fermer le dialogue/);
      assert.ok(await tip.evaluate((e) => {
        const r = e.getBoundingClientRect();
        return e.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      }), "infobulle visible au-dessus du dialogue");
      await page.keyboard.press("Escape"); // ferme d'abord l'infobulle, la surcouche du dessus
      await page.waitForFunction(() => !document.querySelector('[data-slot="tip"]'));
      assert.equal(await page.getByRole("dialog").count(), 1, "le dialogue reste ouvert");
      await page.keyboard.press("Escape");
      await page.getByRole("dialog").waitFor({ state: "detached" });

      // confirm() : focus sur l'action principale, Entrée confirme.
      const dialog = page.getByRole("dialog");
      await page.getByRole("button", { name: "Archiver", exact: true }).click();
      await dialog.waitFor();
      await settle(page);
      assert.equal((await box(dialog)).radius, "12px");
      assert.equal(await activeName(page), "Archiver");
      await page.keyboard.press("Enter");
      await dialog.waitFor({ state: "detached" });
      assert.equal(await page.getByTestId("reponse").textContent(), "Discussion archivée.");

      // Échap annule et rend le focus au bouton d'origine ; rien n'est archivé.
      await page.getByRole("button", { name: "Archiver", exact: true }).click();
      await dialog.waitFor();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      await focusReturnsTo(page, "Archiver");
      assert.equal(await page.getByTestId("reponse").textContent(), "Archivage annulé.");

      // Action qui réussit : « Envoyée » puis fermeture.
      await page.getByRole("button", { name: "Envoyer la relance" }).click();
      await page.keyboard.press("Enter");
      await dialog.getByRole("button", { name: "Envoyée" }).waitFor();
      await dialog.waitFor({ state: "detached" });

      // Échec : écrit dans le dialogue, qui reste ouvert, focus rendu à l'action.
      await page.getByRole("button", { name: "Supprimer (échec simulé)" }).click();
      await page.keyboard.press("Enter");
      await dialog.getByRole("alert").getByText("Le serveur ne répond pas. Réessayez dans un instant.").waitFor();
      // Suppression : action principale pleine, en rouge, lisible.
      const [fond, encre, danger] = await dialog.getByRole("button", { name: "Supprimer" }).evaluate((e) => [
        getComputedStyle(e).backgroundColor, getComputedStyle(e).color,
        getComputedStyle(document.documentElement).getPropertyValue("--danger").trim(),
      ]);
      assert.equal(fond, `rgb(${[1, 3, 5].map((i) => parseInt(danger.slice(i, i + 2), 16)).join(", ")})`, `fond ${fond} / ${danger}`);
      assert.notEqual(encre, fond);
      assert.equal(await dialog.count(), 1);
      await focusReturnsTo(page, "Supprimer");
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
    } finally {
      await ctx.close();
    }
  });
});
