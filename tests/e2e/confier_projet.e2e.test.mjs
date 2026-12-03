// « Confier un projet » à l'écran : Accueil, page du projet, carte finale, À valider. Projets semés par
// mission-fixture.mjs ; les routes qui lanceraient une IA (création, réponse) sont interceptées : aucune vraie IA.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { startHarness } from "./harness.mjs";
import { expert } from "./nav.mjs";

/** Les modèles choisis accompagnent chaque réponse : vérifiés, puis retirés pour comparer le reste du corps. */
function sansModeles(corps) {
  const { models, ...reste } = corps ?? {};
  assert.equal(typeof models, "object", "les modèles choisis partent avec la réponse");
  return reste;
}

let harness;
before(async () => { harness = await startHarness({ port: 9611, fixtureConnector: true, fixtureMissions: true }); }, { timeout: 120_000 });
after(async () => { await harness?.close(); });

const accueil = (page) => page.getByRole("navigation", { name: "Espaces" }).getByRole("button", { name: "Accueil", exact: true }).click();
const ouvrir = async (page, titre) => {
  await page.getByRole("region", { name: "Projets confiés" }).getByRole("button", { name: new RegExp(titre) }).click();
  await page.getByRole("heading", { level: 1, name: titre }).waitFor();
};

test("Accueil simple : bouton, zone de saisie dessous, projets limités à six puis « Voir les autres », phrase vivante seulement en cours", async () => {
  const { ctx, page } = await harness.newPage();
  try {
    await accueil(page);
    const bouton = page.getByRole("button", { name: "Confier un projet", exact: true });
    await bouton.waitFor();
    const zone = await page.locator(".v3-home-ask--simple textarea").boundingBox();
    assert.ok(zone.y > (await bouton.boundingBox()).y, "la zone de saisie vient sous le bouton");
    const projets = page.getByRole("region", { name: "Projets confiés" });
    await projets.getByRole("button", { name: /Site du salon/ }).waitFor();
    assert.equal(await projets.locator("li").count(), 6);
    await projets.getByRole("button", { name: "Voir les 2 autres" }).click();
    assert.equal(await projets.locator("li").count(), 8);
    assert.match(await projets.getByRole("button", { name: /Site de la boulangerie/ }).innerText(), /Je crée la page Contact/);
    assert.doesNotMatch(await projets.getByRole("button", { name: /Menu du restaurant/ }).innerText(), /Je crée la page Contact/);
  } finally { await ctx.close(); }
});

test("Accueil : un échec de lecture des projets ne dit pas « Aucun projet » et se réessaie", async () => {
  const { ctx, page } = await harness.newPage({ beforeGoto: (p) => p.route("**/api/missions", (r) => r.fulfill({ status: 500, json: { error: "panne" } })) });
  try {
    await accueil(page);
    await page.getByText("Je n'arrive pas à lire vos projets pour l'instant.").waitFor();
    assert.equal(await page.getByText("Aucun projet pour l'instant.").count(), 0);
    await page.unroute("**/api/missions");
    await page.getByRole("button", { name: "Réessayer" }).click();
    await page.getByRole("region", { name: "Projets confiés" }).getByRole("button", { name: /Site du salon/ }).waitFor();
  } finally { await ctx.close(); }
});

test("Projet prêt : le résultat domine, une seule mise en ligne, le focus suit, Ctrl+Entrée envoie le changement au lieu d'accepter", async () => {
  const { ctx, page } = await harness.newPage();
  try {
    const envois = [];
    await page.route("**/api/missions/m-pret/answer", async (r) => {
      envois.push(sansModeles(r.request().postDataJSON()));
      const { mission } = await (await r.fetch({ url: `${harness.baseUrl}/api/missions/m-pret`, method: "GET", postData: undefined })).json();
      await r.fulfill({ json: { mission: { ...mission, state: "building", step: 2, updatedAt: new Date().toISOString() } } });
    });
    await accueil(page);
    await ouvrir(page, "Site du salon");
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), "H1", "le titre du projet prend le focus");
    const carte = await page.getByRole("heading", { name: "Votre projet est prêt" }).boundingBox();
    const apercu = await page.getByText("Votre site, en vrai").first().boundingBox();
    const details = await page.getByText("Détails", { exact: true }).boundingBox();
    assert.ok(carte.y < apercu.y && apercu.y < details.y, "carte, aperçu, puis détails");
    assert.equal(await page.getByRole("button", { name: /^Mettre en ligne$/ }).count(), 1, "un seul bouton de mise en ligne");
    assert.equal(await page.locator('[aria-current="step"]').count(), 0);
    assert.equal(await page.getByRole("button", { name: "Changer", exact: true }).count(), 0);
    await page.getByRole("button", { name: "Je veux changer quelque chose" }).click();
    const champ = page.getByRole("textbox", { name: "Ce que vous voulez changer" });
    assert.equal(await champ.evaluate((el) => el === document.activeElement), true, "le champ prend le focus");
    await champ.fill("Plutôt en bleu");
    await champ.press("ControlOrMeta+Enter");
    await page.getByRole("button", { name: "Arrêter" }).waitFor();
    assert.deepEqual(envois, [{ kind: "change", text: "Plutôt en bleu" }]);
    // Le champ a disparu avec la carte : le focus revient au titre, pas en haut de la page.
    await page.waitForFunction(() => document.activeElement?.tagName === "H1");
  } finally { await page.unrouteAll({ behavior: "wait" }); await ctx.close(); }
});

test("« C'est bon » au clavier : le focus revient au titre du projet, pas en haut de la page", async () => {
  const { ctx, page } = await harness.newPage();
  try {
    await page.route("**/api/missions/m-pret/answer", async (r) => {
      const { mission } = await (await r.fetch({ url: `${harness.baseUrl}/api/missions/m-pret`, method: "GET", postData: undefined })).json();
      await r.fulfill({ json: { mission: { ...mission, state: "done", updatedAt: new Date().toISOString() } } });
    });
    await accueil(page);
    await ouvrir(page, "Site du salon");
    const cestBon = page.getByRole("button", { name: /^C'est bon/ });
    await cestBon.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("heading", { name: "Projet accepté" }).waitFor();
    await page.waitForFunction(() => document.activeElement?.tagName === "H1");
  } finally { await page.unrouteAll({ behavior: "wait" }); await ctx.close(); }
});

test("Projet en travail : « Changer » est grisé et dit pourquoi, rien n'est envoyé au serveur", async () => {
  const { ctx, page } = await harness.newPage();
  try {
    const envois = [];
    await page.route("**/api/missions/m-travail/answer", (r) => { envois.push(sansModeles(r.request().postDataJSON())); return r.fulfill({ status: 409, json: { error: "Boby travaille déjà dans cette discussion." } }); });
    await accueil(page);
    await ouvrir(page, "Site de la boulangerie");
    const changer = page.getByRole("button", { name: "Changer", exact: true });
    await changer.waitFor();
    assert.equal(await changer.isDisabled(), true);
    await page.getByText(/Vous pourrez changer un choix quand le travail sera fini/).waitFor();
    assert.match(await changer.getAttribute("aria-describedby") ?? "", /./);
    await changer.click({ force: true });
    assert.equal(await page.getByRole("textbox", { name: "Ce que vous voulez à la place" }).count(), 0);
    assert.deepEqual(envois, []);
  } finally { await page.unrouteAll({ behavior: "wait" }); await ctx.close(); }
});

test("Fenêtre « Confier un projet » : un refus rend le focus au champ, et l'ancien refus ne revient pas à la réouverture", async () => {
  const { ctx, page } = await harness.newPage();
  try {
    await page.route("**/api/missions", (r) => r.request().method() === "POST" ? r.fulfill({ status: 409, json: { error: "Boby travaille déjà dans cette discussion." } }) : r.continue());
    await accueil(page);
    const ouvrirFenetre = () => page.getByRole("button", { name: "Confier un projet", exact: true }).click();
    await ouvrirFenetre();
    const dialog = page.getByRole("dialog", { name: "Confier un projet" });
    const champ = dialog.getByRole("textbox", { name: "Ce que vous voulez" });
    await champ.fill("Un site pour ma boulangerie");
    await champ.press("ControlOrMeta+Enter");
    await dialog.getByRole("alert").filter({ hasText: "Boby travaille déjà" }).waitFor();
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Ce que vous voulez");
    await dialog.getByRole("button", { name: "Annuler" }).click();
    await dialog.waitFor({ state: "detached" });
    await ouvrirFenetre();
    await page.getByRole("dialog", { name: "Confier un projet" }).getByRole("textbox", { name: "Ce que vous voulez" }).waitFor();
    assert.equal(await page.getByRole("dialog", { name: "Confier un projet" }).getByRole("alert").count(), 0);
  } finally { await page.unrouteAll({ behavior: "wait" }); await ctx.close(); }
});

test("Projet prêt avec question : « C'est bon » reste, Ctrl+Entrée dans la réponse envoie la réponse", async () => {
  const { ctx, page } = await harness.newPage();
  try {
    const envois = [];
    await page.route("**/api/missions/m-question/answer", async (r) => { envois.push(sansModeles(r.request().postDataJSON())); await r.fulfill({ status: 409, json: { error: "Un tour est déjà en cours." } }); });
    await accueil(page);
    await ouvrir(page, "Logiciel de rendez-vous");
    await page.getByRole("button", { name: /^C'est bon/ }).waitFor();
    await page.getByText("Quelle couleur pour le bouton ?").first().waitFor();
    const reponse = page.getByRole("textbox", { name: "Votre réponse" });
    await reponse.fill("Bleu");
    await reponse.press("ControlOrMeta+Enter");
    await page.getByText("Un tour est déjà en cours.").waitFor();
    assert.deepEqual(envois, [{ kind: "reply", text: "Bleu" }]);
  } finally { await page.unrouteAll({ behavior: "wait" }); await ctx.close(); }
});

test("Échec et arrêt : « Réessayer » et « Reprendre », aucune étape en cours", async () => {
  const { ctx, page } = await harness.newPage();
  try {
    await accueil(page);
    await ouvrir(page, "Carnet de clients");
    await page.getByRole("button", { name: "Réessayer" }).waitFor();
    assert.equal(await page.locator('[aria-current="step"]').count(), 0);
    await page.locator("header", { has: page.locator("h1") }).getByRole("button", { name: "Accueil", exact: true }).click();
    await page.getByRole("button", { name: "Confier un projet", exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Confier un projet", "retour : le bouton reprend le focus");
    await ouvrir(page, "Page de l'association");
    await page.getByRole("button", { name: "Reprendre" }).waitFor();
  } finally { await ctx.close(); }
});

test("Lecture ratée d'un projet : « Réessayer » ; projet absent : « Je ne retrouve pas ce projet »", async () => {
  const { ctx, page } = await harness.newPage();
  try {
    await accueil(page);
    await page.getByRole("region", { name: "Projets confiés" }).getByRole("button", { name: /Site du salon/ }).waitFor();
    await page.route("**/api/missions/m-pret", (r) => r.request().method() === "GET" ? r.fulfill({ status: 500, json: { error: "panne" } }) : r.continue());
    await page.getByRole("region", { name: "Projets confiés" }).getByRole("button", { name: /Site du salon/ }).click();
    await page.getByText("Je n'arrive pas à lire ce projet.").waitFor();
    await page.unroute("**/api/missions/m-pret");
    await page.getByRole("button", { name: "Réessayer" }).click();
    await page.getByRole("heading", { level: 1, name: "Site du salon" }).waitFor();
    await page.locator("header", { has: page.locator("h1") }).getByRole("button", { name: "Accueil", exact: true }).click();
    await page.route("**/api/missions/m-pret", (r) => r.fulfill({ status: 404, json: { error: "Projet introuvable." } }));
    await page.getByRole("region", { name: "Projets confiés" }).getByRole("button", { name: /Site du salon/ }).click();
    await page.getByText("Je ne retrouve pas ce projet.").waitFor();
  } finally { await page.unrouteAll({ behavior: "wait" }); await ctx.close(); }
});

test("« Accueil » de la palette ramène de la page projet à l'Accueil", async () => {
  const { ctx, page } = await harness.newPage();
  try {
    await accueil(page);
    await ouvrir(page, "Site du salon");
    await page.keyboard.press("ControlOrMeta+k");
    const palette = page.getByRole("dialog", { name: "Palette de commandes" });
    await palette.getByRole("textbox").fill("Accueil");
    await palette.getByRole("button", { name: /^↗ Accueil / }).click();
    await page.getByRole("button", { name: "Confier un projet", exact: true }).waitFor();
  } finally { await ctx.close(); }
});

test("Un projet prêt attend dans « Vous attendent » et s'ouvre sur sa page", async () => {
  const { ctx, page } = await harness.newPage();
  try {
    await accueil(page);
    const attente = page.locator('[data-slot="waiting"]');
    await attente.getByText(/Projet prêt/).first().waitFor();
    await attente.getByRole("button", { name: /Ouvrir/ }).click();
    await page.getByRole("heading", { level: 1 }).waitFor();
    assert.equal(await page.getByRole("heading", { name: /Votre projet est prêt/ }).count(), 1, "la page du projet, pas la discussion");
  } finally { await ctx.close(); }
});

test("Fenêtre « Confier un projet » : « Confier à Boby » ouvre la page du projet, qui prend le focus", async () => {
  const { ctx, page } = await harness.newPage();
  try {
    await page.route("**/api/missions", async (r) => {
      if (r.request().method() !== "POST") return r.continue();
      const { mission } = await (await r.fetch({ url: `${harness.baseUrl}/api/missions/m-travail`, method: "GET", postData: undefined })).json();
      await r.fulfill({ status: 201, json: { mission } });
    });
    await accueil(page);
    await page.getByRole("button", { name: "Confier un projet", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Confier un projet" });
    await dialog.getByRole("textbox", { name: "Ce que vous voulez" }).fill("Un site pour ma boulangerie");
    await dialog.getByRole("button", { name: "Confier à Boby" }).click();
    await page.getByRole("heading", { level: 1, name: "Site de la boulangerie" }).waitFor();
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), "H1");
  } finally { await page.unrouteAll({ behavior: "wait" }); await ctx.close(); }
});

test("Mode Expert : blocs sur toute la largeur, pas de zone de saisie au-dessus d'un projet", async () => {
  const { ctx, page } = await harness.newPage();
  try {
    await expert(page);
    await accueil(page);
    const bouton = page.getByRole("button", { name: "Confier un projet", exact: true });
    await bouton.waitFor();
    const projets = await page.getByRole("region", { name: "Projets confiés" }).boundingBox();
    assert.ok(projets.y > (await bouton.boundingBox()).y && Math.abs(projets.x - (await bouton.boundingBox()).x) < 2, "Projets confiés sous le bouton, même colonne");
    assert.ok(await page.locator(".v3-home-ask").isVisible());
    await ouvrir(page, "Site du salon");
    assert.equal(await page.locator(".v3-home-ask").count(), 0);
  } finally { await ctx.close(); }
});
