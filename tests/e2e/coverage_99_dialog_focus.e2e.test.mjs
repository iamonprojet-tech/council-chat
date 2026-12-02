// Piège de focus des dialogues applicatifs (`AppDialog`).
//
// Comportements UI observables uniquement : ordre de focus réel dans le DOM,
// bouclage Tab / Shift+Tab, fermeture au clic sur l'arrière-plan et
// libération du focus à la fermeture. Aucune donnée simulée n'est
// présentée comme preuve backend : le dialogue exercé est celui du budget
// local, dont la persistance est un `localStorage` du navigateur.

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";
import { goTo } from "./nav.mjs";

let harness;

before(async () => {
  harness = await startHarness({ port: 8842 });
}, { timeout: 120_000 });

after(async () => {
  if (harness) await harness.close();
});

/** Identité lisible de l'élément focalisé, pour des assertions parlantes. */
const activeLabel = (page) => page.evaluate(() => {
  const element = document.activeElement;
  if (!element) return null;
  return element.getAttribute("aria-label") ?? element.textContent?.trim() ?? element.tagName;
});

describe("gate 99 — piège de focus des dialogues", () => {
  it("boucle le focus dans le dialogue, le libère à la fermeture et se ferme sur l'arrière-plan", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      await goTo(page, "Réglages");
      await page.getByRole("navigation", { name: "Sections des réglages" }).getByRole("button", { name: "Budget", exact: true }).click();
      const trigger = page.getByRole("button", { name: "Modifier le budget quotidien" });
      await trigger.click();

      const dialog = page.getByRole("dialog", { name: "Budget quotidien" });
      await dialog.waitFor();
      // Le focus initial est posé dans une frame d'animation : on attend qu'il
      // soit réellement entré dans le dialogue avant de l'observer.
      await page.waitForFunction(
        () => document.activeElement?.closest(".boby-dialog") !== null,
        null,
        { timeout: 5_000 },
      );

      // Le dialogue porte une description : elle doit être annoncée, donc liée
      // par aria-describedby (et pas seulement affichée).
      const describedBy = await dialog.getAttribute("aria-describedby");
      assert.ok(describedBy, "aria-describedby absent alors qu'une description est fournie");
      assert.equal(
        await page.locator(`#${describedBy}`).textContent(),
        "Plafond du jour, en dollars, pour les travaux que boby lance seul (tâches autonomes, routines, ordres de travail) : au-delà, ils s’arrêtent jusqu’à demain. C’est une estimation, pas votre facture ; les discussions ne sont pas bloquées.",
      );

      // Sans élément marqué [data-dialog-autofocus], le focus initial va sur
      // Annuler : ouvrir un dialogue ne doit jamais laisser le focus derrière
      // lui, dans la page sous-jacente.
      const cancel = dialog.getByRole("button", { name: "Annuler" });
      assert.equal(await cancel.evaluate((element) => element === document.activeElement), true);

      // Le champ doit porter une valeur valide pour que « Enregistrer » ne soit
      // pas `disabled` : un bouton désactivé est légitimement hors du cycle.
      const input = dialog.getByRole("spinbutton", { name: /Limite/ });
      await input.fill("12.50");
      const confirm = dialog.getByRole("button", { name: "Enregistrer" });
      assert.equal(await confirm.isDisabled(), false);

      // Ordre DOM du dialogue : [champ, Annuler, Enregistrer].
      // Depuis le dernier élément, Tab reboucle sur le premier.
      await confirm.focus();
      await page.keyboard.press("Tab");
      assert.equal(
        await input.evaluate((element) => element === document.activeElement),
        true,
        `Tab depuis le dernier élément n'a pas rebouclé (focus: ${await activeLabel(page)})`,
      );

      // Depuis le premier élément, Shift+Tab reboucle sur le dernier.
      await page.keyboard.press("Shift+Tab");
      assert.equal(
        await confirm.evaluate((element) => element === document.activeElement),
        true,
        `Shift+Tab depuis le premier élément n'a pas rebouclé (focus: ${await activeLabel(page)})`,
      );

      // Le focus ne s'échappe jamais du dialogue, même après plusieurs Tab.
      for (let index = 0; index < 5; index += 1) await page.keyboard.press("Tab");
      assert.equal(
        await dialog.evaluate((element) => element.contains(document.activeElement)),
        true,
        `le focus a quitté le dialogue (focus: ${await activeLabel(page)})`,
      );

      // Clic sur l'arrière-plan (et non sur le panneau) : annulation.
      await page.locator(".boby-dialog-backdrop").click({ position: { x: 4, y: 4 } });
      assert.equal(await dialog.count(), 0);

      // À la fermeture, le focus ne reste jamais sur un nœud démonté : il est
      // rendu au document, et plus aucun dialogue ne le retient.
      // (Constat mesuré : il n'atterrit PAS sur le déclencheur — voir le défaut
      // signalé dans le rapport ; ce test fixe le comportement réel, pas un
      // comportement souhaité.)
      assert.equal(
        await page.evaluate(() => document.activeElement?.closest(".boby-dialog") ?? null),
        null,
      );
      assert.equal(await page.evaluate(() => document.activeElement !== null), true);
      // Annuler n'enregistre rien : le plafond du serveur reste celui par défaut.
      assert.equal(await page.evaluate(() => fetch("/api/usage/costs").then((r) => r.json()).then((j) => j.dailyBudgetUsd)), 5);
    } finally {
      await ctx.close();
    }
  });

  it("place le focus initial sur l'élément marqué quand le dialogue en désigne un", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      await goTo(page, "Connecteurs");
      await page.getByRole("heading", { name: "Services branchés" }).waitFor();

      // Le dialogue d'ajout de connecteur désigne explicitement son premier
      // champ : c'est lui qui reçoit le focus, pas le bouton d'annulation.
      await page.getByRole("button", { name: /^Ajouter un (premier )?service$/ }).click();
      const dialog = page.getByRole("dialog", { name: "Ajouter un service" });
      await dialog.waitFor();
      await page.waitForFunction(
        () => document.activeElement?.closest(".boby-dialog") !== null,
        null,
        { timeout: 5_000 },
      );
      const marked = dialog.locator("[data-dialog-autofocus]").first();
      assert.equal(await marked.count(), 1);
      assert.equal(
        await marked.evaluate((element) => element === document.activeElement),
        true,
        `le focus initial n'est pas sur l'élément marqué (focus: ${await activeLabel(page)})`,
      );

      await page.keyboard.press("Escape");
      assert.equal(await dialog.count(), 0);
    } finally {
      await ctx.close();
    }
  });
});
