// Interface v3, coquille (vague 1.3a du plan v3), contre le vrai serveur de labo :
// cinq espaces sans sous-listes, onglets en tête des espaces à plusieurs écrans,
// liste des discussions toujours là avec recherche filtrante (⌘⇧F, Échap la
// vide), mode Simple sans machinerie ni terminal, mode Expert retenu ; barres
// de 48 et 24 px, arrêt d'urgence dans le menu du pied, la palette et ⌘⇧.

import { strict as assert } from "node:assert";
import { after, before, describe, it } from "node:test";

import { startHarness } from "./harness.mjs";

let harness;

before(async () => {
  harness = await startHarness({ port: 8983, fixtureConnector: true });
}, { timeout: 120_000 });

after(async () => {
  if (harness) await harness.close();
});

const setFeature = (page, key, value) => page.evaluate(async ([k, v]) => (await fetch("/api/settings/features", {
  method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
  body: JSON.stringify({ key: k, value: v }),
})).json(), [key, value]);
const createConversation = (page, title) => page.evaluate(async (t) => (await fetch("/api/conversations", {
  method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
  body: JSON.stringify({ title: t, mode: "direct" }),
})).json(), title);

async function openV3(page, expert) {
  for (const [k, v] of [["day.screen.enabled", true], ["ui.v2.enabled", true], ["ui.v3.enabled", true], ["ui.expert.enabled", expert]]) {
    assert.equal((await setFeature(page, k, v)).ok, true, k);
  }
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForFunction(() => document.documentElement.classList.contains("v3"));
}

describe("interface v3 : coquille", () => {
  it("cinq espaces sans sous-listes ; onglets en tête ; liste des discussions sur l'Accueil, filtrée", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      await createConversation(page, "Devis Lefèvre");
      const broken = await createConversation(page, "Relance facture F-118");
      await createConversation(page, "Fournisseur de chêne pour la cuisine Garnier");
      await openV3(page, false);
      const nav = page.getByRole("navigation", { name: "Espaces" });
      assert.deepEqual(await nav.getByRole("button").allInnerTexts(), ["Accueil", "À valider", "Discussions", "Travaux", "Bibliothèque"]);

      await nav.getByRole("button", { name: "Accueil" }).click();
      const tabs = page.getByRole("navigation", { name: "Écrans de l'espace" });
      assert.deepEqual(await tabs.getByRole("button").allInnerTexts(), ["Tableau de bord", "Ma journée"]);
      // La liste des discussions reste visible hors de Discussions.
      const side = page.locator(".bclaude__side");
      await side.getByText("Devis Lefèvre").waitFor();
      await side.getByText("Relance facture F-118").waitFor();

      // Titre coupé : infobulle avec le titre entier ; titre qui tient : aucune bulle ; jamais de `title` natif.
      await side.getByText("Fournisseur de chêne pour la cuisine Garnier").hover();
      await page.getByRole("tooltip", { name: "Fournisseur de chêne pour la cuisine Garnier" }).waitFor();
      await side.getByText("Devis Lefèvre").hover();
      await page.waitForTimeout(500);
      assert.equal(await page.getByRole("tooltip").count(), 0, "un titre entier n'a pas de bulle");
      assert.equal(await side.locator("[title]").count(), 0);
      await page.keyboard.press("ControlOrMeta+Shift+F");
      const filter = page.getByRole("searchbox", { name: /Filtrer les discussions/ });
      assert.equal(await filter.evaluate((el) => el === document.activeElement), true, "⌘⇧F place le curseur dans le filtre");
      await page.waitForTimeout(300);
      assert.equal(await page.getByText(/Mode Focus/).count(), 0, "⌘⇧F n'allume pas le mode Focus (⌘F)");
      await page.keyboard.type("lefevre");
      await side.getByText("Relance facture F-118").waitFor({ state: "detached" });
      assert.equal(await side.getByText("Devis Lefèvre").count(), 1);
      await page.keyboard.type(" zzz");
      await side.getByText("Rien pour « lefevre zzz ».").waitFor();
      await side.getByRole("button", { name: "Effacer le filtre" }).waitFor();
      await page.keyboard.press("Escape");
      assert.equal(await filter.inputValue(), "");
      await side.getByText("Relance facture F-118").waitFor();

      // Choisir une discussion depuis l'Accueil l'ouvre à l'écran ; illisible, on reste où l'on est.
      await page.route((url) => url.pathname === `/api/conversations/${broken.id}`, (route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "panne" }) }));
      await side.getByText("Relance facture F-118").click();
      await page.waitForTimeout(800);
      assert.equal(await nav.getByRole("button", { name: "Accueil" }).getAttribute("aria-current"), "page", "chargement en échec : pas de navigation");
      await side.getByText("Devis Lefèvre").click();
      await nav.locator('[aria-current="page"]', { hasText: "Discussions" }).waitFor();
      await nav.getByRole("button", { name: "Accueil" }).click();

      await tabs.getByRole("button", { name: "Ma journée" }).click();
      assert.equal(await tabs.getByRole("button", { name: "Ma journée" }).getAttribute("aria-current"), "page");
      assert.equal(await nav.getByRole("button", { name: "Accueil" }).getAttribute("aria-current"), "page");
    } finally {
      await ctx.close();
    }
  });

  it("Simple : ni machinerie ni terminal ; Expert : les deux, retenu au rechargement", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      await openV3(page, false);
      await page.getByRole("navigation", { name: "Espaces" }).getByRole("button", { name: "Travaux" }).click();
      const tabs = page.getByRole("navigation", { name: "Écrans de l'espace" });
      await tabs.getByRole("button", { name: "Projets" }).waitFor();
      assert.equal(await tabs.getByRole("button", { name: "Studio" }).count(), 0);
      assert.equal(await tabs.getByRole("button", { name: "Missions" }).count(), 0);
      // Noms métier en Simple, les mêmes dans l'onglet et dans la barre d'outils.
      await tabs.getByRole("button", { name: "Tâches autonomes" }).click();
      await page.locator(".v2-tbar__sub", { hasText: "Tâches autonomes" }).waitFor();
      assert.equal(await page.locator(".cc-terminal").isVisible(), false, "pas de terminal en Simple");

      const mode = page.getByRole("radiogroup", { name: "Affichage" });
      assert.equal(await mode.getByRole("radio", { name: "Simple" }).getAttribute("aria-checked"), "true");
      await mode.getByRole("radio", { name: "Expert" }).click();
      await tabs.getByRole("button", { name: "Studio" }).waitFor();
      await page.locator(".cc-terminal").waitFor();
      // Revenir en Simple masque le terminal sans le démonter (sa session continue).
      const term = await page.locator(".cc-terminal").elementHandle();
      await mode.getByRole("radio", { name: "Simple" }).click();
      await page.locator(".cc-terminal").waitFor({ state: "hidden" });
      assert.equal(await term.evaluate((el) => el.isConnected), true, "le terminal reste monté");
      await mode.getByRole("radio", { name: "Expert" }).click();
      await page.locator(".cc-terminal").waitFor();

      await page.reload({ waitUntil: "networkidle" });
      await page.getByRole("navigation", { name: "Espaces" }).getByRole("button", { name: "Travaux" }).click();
      await page.getByRole("navigation", { name: "Écrans de l'espace" }).getByRole("button", { name: "Studio" }).waitFor();
      assert.equal(await page.getByRole("radio", { name: "Expert" }).getAttribute("aria-checked"), "true");
    } finally {
      await ctx.close();
    }
  });

  it("barres 48 et 24 px ; arrêt d'urgence rangé : menu du pied, ⌘⇧., palette, bandeau seulement quand il est actif", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      await page.evaluate(() => localStorage.setItem("boby.claudeSys.v2", "1"));
      await openV3(page, false);
      assert.equal(Math.round((await page.locator(".bclaude__top").boundingBox()).height), 48);
      assert.equal(Math.round((await page.locator(".v2-sbar").boundingBox()).height), 24);
      assert.equal(await page.locator(".bclaude__top .bclaude__halt-btn").count(), 0, "plus d'arrêt d'urgence dans la barre d'outils");
      assert.equal(await page.getByRole("button", { name: /panneau système/ }).count(), 0, "panneau système en Expert seulement");
      assert.equal(await page.locator(".bclaude__sys").count(), 0, "resté ouvert en Expert, il ne s'affiche pas en Simple");

      // ⌘⇧. : confirmation ; Échap annule sans rien arrêter.
      await page.keyboard.press("ControlOrMeta+Shift+Period");
      const dialog = page.getByRole("dialog", { name: "Tout arrêter ?" });
      await dialog.waitFor();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      assert.equal(await page.getByText("Arrêt d’urgence actif").count(), 0);

      // Refus du serveur : l'erreur s'écrit dans le dialogue, qui reste ouvert ; rien n'est arrêté.
      await page.route("**/api/autonomy/halt", (route) => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Serveur occupé" }) }));
      await page.keyboard.press("ControlOrMeta+Shift+Period");
      await dialog.waitFor();
      await dialog.getByRole("button", { name: "Tout arrêter" }).click();
      await dialog.getByRole("alert").waitFor();
      assert.equal(await page.getByText("Arrêt d’urgence actif").count(), 0);
      await dialog.getByRole("button", { name: "Annuler" }).click();
      await dialog.waitFor({ state: "detached" });
      // Réseau coupé : la cause est dite en français.
      await page.unroute("**/api/autonomy/halt");
      await page.route("**/api/autonomy/halt", (route) => route.abort("failed"));
      await page.keyboard.press("ControlOrMeta+Shift+Period");
      await dialog.getByRole("button", { name: "Tout arrêter" }).click();
      await dialog.getByRole("alert").filter({ hasText: /arrêt non confirmé/i }).waitFor();
      await dialog.getByRole("button", { name: "Annuler" }).click();
      await dialog.waitFor({ state: "detached" });
      await page.unroute("**/api/autonomy/halt");

      // Menu du pied : Tout arrêter → confirmé → bandeau.
      await page.getByRole("button", { name: "Plus d’actions" }).click();
      await page.getByRole("menuitem", { name: /Tout arrêter/ }).click();
      await dialog.waitFor();
      await dialog.getByRole("button", { name: "Tout arrêter" }).click();
      await page.getByText("Arrêt d’urgence actif : aucune tâche autonome ne démarre.").waitFor();
      const status = await page.evaluate(async () => (await fetch("/api/autonomy/status", { credentials: "same-origin" })).json());
      assert.equal(status.halted, true);

      // Lever l'arrêt depuis le bandeau.
      await page.getByRole("alert").getByRole("button", { name: "Lever l’arrêt" }).click();
      const lift = page.getByRole("dialog", { name: "Lever l’arrêt d’urgence ?" });
      await lift.getByRole("button", { name: "Lever l’arrêt" }).click();
      await page.getByText("Arrêt d’urgence actif").waitFor({ state: "detached" });

      // Au doigt (écran tactile émulé), la commande d'urgence fait 44 px : réglé dans la primitive.
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
      assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), true, "écran tactile émulé");
      const more = await page.getByRole("button", { name: "Plus d’actions" }).boundingBox();
      assert.deepEqual([Math.round(more.width), Math.round(more.height)], [44, 44]);
      await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });

      // ⌘⇧. palette ouverte : la palette se ferme, Entrée confirme bien l'arrêt puis on le lève.
      await page.keyboard.press("ControlOrMeta+k");
      await page.getByRole("dialog", { name: "Palette de commandes" }).waitFor();
      await page.keyboard.press("ControlOrMeta+Shift+Period");
      await page.getByRole("dialog", { name: "Palette de commandes" }).waitFor({ state: "detached" });
      await dialog.waitFor();
      await page.keyboard.press("Enter");
      await page.getByText("Arrêt d’urgence actif : aucune tâche autonome ne démarre.").waitFor();
      // Arrêt levé ailleurs (autre onglet) : le menu relu à l'ouverture propose « Tout arrêter ».
      await page.evaluate(async () => fetch("/api/autonomy/halt", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ halt: false }) }));
      await page.getByRole("button", { name: "Plus d’actions" }).click();
      await page.getByRole("menuitem", { name: /Tout arrêter/ }).waitFor();
      await page.keyboard.press("Escape");

      // Palette : l'entrée existe.
      await page.keyboard.press("ControlOrMeta+k");
      const palette = page.getByRole("dialog", { name: "Palette de commandes" });
      await palette.waitFor();
      await page.keyboard.type("arrêter");
      await palette.getByText("Tout arrêter").waitFor();
    } finally {
      await ctx.close();
    }
  });

  it("v3 éteinte : retour à la barre latérale v2", async () => {
    const { ctx, page } = await harness.newPage();
    try {
      assert.equal((await setFeature(page, "ui.v2.enabled", true)).ok, true);
      assert.equal((await setFeature(page, "ui.v3.enabled", false)).ok, true);
      await page.reload({ waitUntil: "networkidle" });
      const nav = page.getByRole("navigation", { name: "Espaces" });
      await nav.getByRole("button", { name: "Discuter" }).waitFor();
      assert.equal(await page.getByRole("navigation", { name: "Écrans de l'espace" }).count(), 0);
      assert.equal(await page.getByRole("radiogroup", { name: "Affichage" }).count(), 0);
    } finally {
      await ctx.close();
    }
  });
});
