// Interface v3, sélecteur d'IA (vague 1.4b du plan v3), contre le vrai serveur de
// labo : le récapitulatif « mode · IA · coût » ouvre un panneau à recherche (aussi
// par ⌘⇧M) ; une équipe enregistrée s'applique en deux gestes ; l'option active
// est annoncée ; au téléphone, la zone de réponse garde sa place. Fichier à part :
// le labo limite les requêtes par session.

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

let harness;

before(async () => {
  harness = await startHarness({ port: 8989, fixtureConnector: true });
}, { timeout: 120_000 });

after(async () => {
  if (harness) await harness.close();
});

const setFeature = (page, key, value) => page.evaluate(async ([k, v]) => (await fetch("/api/settings/features", {
  method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
  body: JSON.stringify({ key: k, value: v }),
})).json(), [key, value]);
const reply = (page) => page.getByText("Réponse locale du fournisseur simulé.", { exact: true });

async function openV3(page, expertMode) {
  // Le récapitulatif « mode · IA · coût » est celui du mode Expert ; le mode Simple dit « Boby s'en occupe · Options ».
  for (const [k, v] of [["ui.v2.enabled", true], ["ui.v3.enabled", true], ["ui.expert.enabled", expertMode]]) {
    const r = await setFeature(page, k, v);
    assert.equal(r.ok, true, `${k} : ${JSON.stringify(r)}`);
  }
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForFunction(() => document.documentElement.classList.contains("v3"));
}

describe("interface v3 : sélecteur d'IA", () => {
  for (const expertMode of [false, true]) it(`sélecteur d'IA, mode ${expertMode ? "Expert" : "Simple"} : ${expertMode ? "récapitulatif « mode · IA · coût », " : "pastille « Boby s'en occupe · Options », "}⌘⇧M, équipe enregistrée appliquée en deux gestes`, async () => {
    const { ctx, page } = await harness.newPage();
    // Mode Expert : le récapitulatif d'origine ; mode Simple : la pastille, sans coût dedans.
    const dit = expertMode ? /^boby choisit · Claude/ : /^Boby s'en occupe · Options$/;
    try {
      await openV3(page, expertMode);
      await page.keyboard.press("ControlOrMeta+Shift+Enter");
      const recap = page.locator(".bclaude__dock .v2-route");
      await recap.waitFor();
      assert.match(await recap.textContent(), dit);
      const cost = page.locator(".bclaude__dock .v3-recap__cost");
      if (expertMode) {
        // Le coût se lit en entier (jamais coupé) à 1440 px.
        assert.match(await cost.textContent(), /abonnement · coût non mesuré/);
        assert.equal(await cost.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true, "coût entier");
      } else assert.equal(await cost.count(), 0, "le mode Simple ne met pas le coût dans la pastille");
      await page.keyboard.press("ControlOrMeta+Shift+M");
      const picker = page.getByRole("dialog", { name: "Choisir les IA" });
      await picker.waitFor();
      assert.equal(await picker.getByRole("combobox", { name: "Chercher une IA ou une équipe" }).evaluate((el) => el === document.activeElement), true);
      // Aux flèches, l'option active est annoncée (aria-activedescendant).
      const search = picker.getByRole("combobox", { name: "Chercher une IA ou une équipe" });
      await search.press("ArrowDown");
      const activeId = await search.getAttribute("aria-activedescendant");
      assert.ok(activeId && await picker.locator(`#${activeId}`).count() === 1);
      await picker.getByRole("button", { name: "Enregistrer cette équipe" }).click();
      await picker.getByRole("textbox", { name: "Nom de l'équipe" }).fill("Mon équipe devis");
      await picker.getByRole("button", { name: "Enregistrer", exact: true }).click();
      await picker.getByRole("option", { name: /Mon équipe devis/ }).waitFor();
      await page.keyboard.press("Escape");
      await picker.waitFor({ state: "detached" });
      await recap.and(page.locator(":focus")).waitFor({ timeout: 2_000 });

      await page.reload({ waitUntil: "networkidle" });
      await page.keyboard.press("ControlOrMeta+Shift+Enter");
      await recap.click();
      await page.getByRole("dialog", { name: "Choisir les IA" }).getByRole("option", { name: /Mon équipe devis/ }).click();
      await page.getByRole("dialog", { name: "Choisir les IA" }).waitFor({ state: "detached" });
      assert.match(await recap.textContent(), dit);

      // Au téléphone, dans une discussion, la zone de réponse garde sa place.
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator(".bclaude__dock textarea").first().fill("Bonjour");
      await page.getByRole("button", { name: "Envoyer", exact: true }).click();
      await page.getByText("Réponse locale du fournisseur simulé.", { exact: true }).waitFor();
      // Un dialogue ouvert (ici « Joindre ») : ⌘⇧M ne change pas l'équipe en dessous.
      await page.getByRole("button", { name: "Joindre un dossier ou un fichier" }).click();
      await page.getByRole("dialog", { name: "Joindre un dossier ou un fichier" }).waitFor();
      await page.keyboard.press("ControlOrMeta+Shift+M");
      await page.waitForTimeout(300);
      assert.equal(await page.getByRole("dialog", { name: "Choisir les IA" }).count(), 0);
      await page.keyboard.press("Escape");
      const area = await page.locator(".bclaude__dock textarea").first().boundingBox();
      assert.ok(area.width >= 150, `zone de réponse de ${area.width} px`);
      // Accueil au téléphone : Envoyer reste dans l'écran.
      await page.getByRole("button", { name: "Ouvrir le menu" }).click();
      await page.getByRole("navigation", { name: "Espaces" }).getByRole("button", { name: "Accueil" }).click();
      const send = await page.locator(".v3-home-ask").getByRole("button", { name: "Envoyer", exact: true }).boundingBox();
      assert.ok(send.x + send.width <= 390, `Envoyer dépasse : ${send.x + send.width} px`);
      const who = page.locator(".v3-home-ask .v3-recap__who");
      assert.equal(await who.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true, `récapitulatif coupé : « ${await who.textContent()} »`);
    } finally {
      await ctx.close();
    }
  });
});
