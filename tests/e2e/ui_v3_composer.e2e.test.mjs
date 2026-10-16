// Interface v3, composer unique (vague 1.4a du plan v3), contre le vrai serveur
// de labo (fournisseur simulé) : « Nouvelle demande » ne crée rien avant le
// premier envoi ; la discussion naît à cet envoi, titrée par la demande ; le
// brouillon reste après un rechargement ; l'Accueil envoie par le même composer
// que le fil, et l'on peut écrire pendant qu'une IA répond (l'envoi attend) ;
// la liste montre les discussions en cours et celles terminées non lues.

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

let harness;

before(async () => {
  harness = await startHarness({ port: 8987, fixtureConnector: true });
}, { timeout: 120_000 });

after(async () => {
  if (harness) await harness.close();
});

const setFeature = (page, key, value) => page.evaluate(async ([k, v]) => (await fetch("/api/settings/features", {
  method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
  body: JSON.stringify({ key: k, value: v }),
})).json(), [key, value]);
const reply = (page) => page.getByText("Réponse locale du fournisseur simulé.", { exact: true });

async function openV3(page) {
  for (const [k, v] of [["ui.v2.enabled", true], ["ui.v3.enabled", true]]) {
    const r = await setFeature(page, k, v);
    assert.equal(r.ok, true, `${k} : ${JSON.stringify(r)}`);
  }
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForFunction(() => document.documentElement.classList.contains("v3"));
}

describe("interface v3 : composer unique", () => {
  it("Nouvelle demande : rien n'est créé avant l'envoi ; brouillon gardé ; titre tiré de la demande", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      await openV3(page);
      let posts = 0;
      page.on("request", (r) => { if (r.method() === "POST" && new URL(r.url()).pathname === "/api/conversations") posts += 1; });
      await page.keyboard.press("ControlOrMeta+n");
      const box = page.locator(".bclaude__dock textarea").first();
      await box.waitFor();
      assert.equal(await box.evaluate((el) => el === document.activeElement), true, "le curseur est dans la zone");
      await page.waitForTimeout(500);
      assert.equal(posts, 0, "aucune discussion créée par « Nouvelle demande »");

      // Une commande qui exige une discussion ne part pas d'une nouvelle demande.
      let searches = 0;
      page.on("request", (r) => { if (new URL(r.url()).pathname.startsWith("/api/search")) searches += 1; });
      await box.fill("/search prix du chêne");
      await box.press("Enter");
      await page.getByText("Cette commande s'applique à une discussion", { exact: false }).first().waitFor();
      assert.equal(searches, 0);

      await box.fill("Comparer trois devis de parquet\nPour la maison Garnier");
      await page.reload({ waitUntil: "networkidle" });
      await page.keyboard.press("ControlOrMeta+n");
      assert.equal(await page.locator(".bclaude__dock textarea").first().inputValue(), "Comparer trois devis de parquet\nPour la maison Garnier", "brouillon gardé au rechargement");

      // Création refusée : la demande reste dans la zone, rien n'est perdu.
      await page.route("**/api/conversations", (route) => (route.request().method() === "POST" ? route.fulfill({ status: 500, contentType: "application/json", body: "{}" }) : route.continue()));
      await page.getByRole("button", { name: "Envoyer", exact: true }).click();
      await page.getByText("Impossible de créer une nouvelle conversation.").first().waitFor();
      assert.equal(await page.locator(".bclaude__dock textarea").first().inputValue(), "Comparer trois devis de parquet\nPour la maison Garnier");
      await page.unroute("**/api/conversations");
      posts = 0;

      // Création lente : un second Entrée pendant l'attente ne crée pas une seconde discussion.
      await page.route("**/api/conversations", async (route) => {
        if (route.request().method() === "POST") await new Promise((r) => setTimeout(r, 1500));
        await route.continue();
      });
      await page.locator(".bclaude__dock textarea").first().press("Enter");
      await page.locator(".bclaude__dock textarea").first().press("Enter");
      await reply(page).waitFor();
      await page.unroute("**/api/conversations");
      assert.equal(posts, 1, "une discussion, créée à l'envoi");
      // Une nouvelle demande en cours d'écriture ne part pas dans une discussion qu'on ouvre ensuite.
      // (Le tour finit à `turn.complete`, après la réponse : Envoyer revient alors.)
      await page.getByRole("button", { name: "Envoyer", exact: true }).waitFor();
      await page.keyboard.press("ControlOrMeta+n");
      await page.locator(".bclaude__dock textarea").first().fill("Brouillon pour plus tard");
      await page.locator(".bclaude__side").getByText("Comparer trois devis de parquet", { exact: true }).click();
      await reply(page).waitFor();
      assert.equal(await page.locator(".bclaude__dock textarea").first().inputValue(), "", "la discussion ouverte n'hérite pas du brouillon");
      await page.locator(".bclaude__dock textarea").first().press("ControlOrMeta+n");
      await page.waitForTimeout(300);
      assert.equal(await page.locator(".bclaude__dock textarea").first().inputValue(), "Brouillon pour plus tard");
      await page.locator(".bclaude__dock textarea").first().fill("");
      await page.locator(".bclaude__side").getByText("Comparer trois devis de parquet", { exact: true }).waitFor();
      assert.equal(await page.getByText(/^Conseil \d/).count(), 0, "jamais « Conseil 16:13 »");
      assert.equal(await page.locator(".bclaude__dock textarea").first().inputValue(), "", "brouillon effacé après l'envoi");
    } finally {
      await ctx.close();
    }
  });

  it("Accueil : le même composer envoie dans une nouvelle discussion ; on écrit pendant une réponse, l'envoi attend", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      await openV3(page);
      await page.getByRole("navigation", { name: "Espaces" }).getByRole("button", { name: "Accueil" }).click();
      assert.equal(await page.getByRole("textbox", { name: "Nouvelle demande" }).count(), 0, "plus de seconde barre de demande");
      const box = page.locator(".v3-home-ask textarea");
      // Posé dans la page : sans ombre au repos, avec son halo de focus.
      await box.focus();
      assert.notEqual(await page.locator(".v3-home-ask .v2-composer").evaluate((el) => getComputedStyle(el).boxShadow), "none", "halo de focus");
      // Une commande lancée de l'Accueil ne vise pas la discussion restée ouverte derrière.
      let searches = 0;
      page.on("request", (r) => { if (new URL(r.url()).pathname.startsWith("/api/search")) searches += 1; });
      await box.fill("/search prix du chêne  ");
      await box.press("Enter");
      await page.getByText("Cette commande s'applique à une discussion", { exact: false }).first().waitFor();
      assert.equal(searches, 0);
      await box.fill("E2E_STOP_PROBE depuis l'accueil");
      await page.getByRole("button", { name: "Envoyer", exact: true }).click();
      await page.getByText("Génération simulée en cours.", { exact: true }).waitFor();
      const dock = page.locator(".bclaude__dock textarea").first();
      await dock.fill("La suite pendant qu'elle répond");
      assert.equal(await dock.inputValue(), "La suite pendant qu'elle répond");
      assert.equal(await page.getByRole("button", { name: "Envoyer", exact: true }).count(), 0, "Arrêter tient la place d'Envoyer");
      // Nouvelle demande pendant le tour : refusée, Arrêter reste à sa place.
      await page.keyboard.press("ControlOrMeta+n");
      await page.getByText("Un tour est en cours : attendez sa fin ou arrêtez-le avant une nouvelle demande.").first().waitFor();
      assert.equal(await dock.inputValue(), "La suite pendant qu'elle répond");
      await page.getByRole("button", { name: "Arrêter", exact: true }).click();
      await page.getByRole("button", { name: "Envoyer", exact: true }).waitFor();
      assert.equal(await dock.inputValue(), "La suite pendant qu'elle répond", "le brouillon survit à l'arrêt");
    } finally {
      await ctx.close();
    }
  });
  it("historique vivant : « En cours · 1 » pendant une réponse ailleurs, puis « Terminées, non lues · 1 » jusqu'à l'ouverture", async () => {
    const watcher = await harness.newPage();
    const writer = await harness.newPage();
    try {
      const make = (page, title) => page.evaluate(async (t) => (await fetch("/api/conversations", {
        method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: t, mode: "direct" }),
      })).json(), title);
      const a = await make(watcher.page, "Chantier Garnier");
      await make(watcher.page, "Facture Perrin");
      await openV3(watcher.page);
      await openV3(writer.page);
      const side = watcher.page.locator(".bclaude__side");
      await side.getByText("Facture Perrin").click();

      // L'autre onglet lance une longue réponse dans « Chantier Garnier » (ouverte par la palette).
      await writer.page.keyboard.press("ControlOrMeta+k");
      await writer.page.keyboard.type("Chantier Garnier");
      await writer.page.getByRole("dialog", { name: "Palette de commandes" }).getByText("Chantier Garnier").first().click();
      await writer.page.locator(".bclaude__dock textarea").first().fill("E2E_STOP_PROBE chantier");
      await writer.page.getByRole("button", { name: "Envoyer", exact: true }).click();
      await writer.page.getByText("Génération simulée en cours.", { exact: true }).waitFor();

      await side.getByText("En cours · 1").waitFor();
      // Le premier message titre la discussion (règle du serveur) : « Chantier Garnier » devient « E2E_STOP_PROBE chantier ».
      const row = side.locator(".bclaude__conv", { hasText: "E2E_STOP_PROBE chantier" });
      await row.locator('[data-slot="status-dot"][aria-label="en cours"]').waitFor();
      assert.equal(await watcher.page.locator(".v2-umsg__bubble", { hasText: "E2E_STOP_PROBE chantier" }).count(), 0, "le fil ouvert ne reçoit pas les messages d'une autre discussion");

      await writer.page.getByRole("button", { name: "Arrêter", exact: true }).click();
      await side.getByText("Terminées, non lues · 1").waitFor();
      await row.locator('[data-slot="status-dot"][aria-label="fini, non lu"]').waitFor();
      assert.equal(await side.getByText(/^En cours/).count(), 0);

      await row.click();
      await side.getByText(/^Terminées, non lues/).waitFor({ state: "detached" });
      assert.equal(await row.locator('[data-slot="status-dot"]').count(), 0, "lue : plus de pastille");
      assert.ok(a.id);
    } catch (e) {
      await watcher.page.screenshot({ path: "/tmp/e2e-v3-watcher.png" });
      await writer.page.screenshot({ path: "/tmp/e2e-v3-writer.png" });
      throw e;
    } finally {
      await watcher.ctx.close();
      await writer.ctx.close();
    }
  });

  it("sélecteur d'IA : récapitulatif « mode · IA · coût », ⌘⇧M, équipe enregistrée appliquée en deux gestes", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      await openV3(page);
      await page.keyboard.press("ControlOrMeta+n");
      const recap = page.locator(".bclaude__dock .v2-route");
      await recap.waitFor();
      assert.match(await recap.textContent(), /^Direct · Claude/);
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

      await page.reload({ waitUntil: "networkidle" });
      await page.keyboard.press("ControlOrMeta+n");
      await recap.click();
      await page.getByRole("dialog", { name: "Choisir les IA" }).getByRole("option", { name: /Mon équipe devis/ }).click();
      await page.getByRole("dialog", { name: "Choisir les IA" }).waitFor({ state: "detached" });
      assert.match(await recap.textContent(), /^Direct · Claude/);

      // Au téléphone, dans une discussion, la zone de réponse garde sa place.
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator(".bclaude__dock textarea").first().fill("Bonjour");
      await page.getByRole("button", { name: "Envoyer", exact: true }).click();
      await page.getByText("Réponse locale du fournisseur simulé.", { exact: true }).waitFor();
      const area = await page.locator(".bclaude__dock textarea").first().boundingBox();
      assert.ok(area.width >= 150, `zone de réponse de ${area.width} px`);
    } finally {
      await ctx.close();
    }
  });
});
