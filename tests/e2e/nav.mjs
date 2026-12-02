// Navigation de l'interface v3 pour les tests : cinq espaces, onglets en tête, Simple / Expert au pied.
// Les tests écrits pour l'ancien menu disent « Catalogue », « Studio »… : ce fichier les mène au bon écran.

/** libellé d'écran → [espace, onglet affiché, réservé au mode Expert] */
const ECRANS = {
  "Tableau de bord": ["Accueil", "Accueil"],
  "Ma journée": ["Accueil"],
  "À valider": ["À valider"],
  Propositions: ["À valider", "À valider"],
  Discussions: ["Discussions"],
  Assistants: ["Discussions"],
  Projets: ["Travaux"],
  "Le bureau": ["Travaux"],
  Missions: ["Travaux", "Améliorer boby", true],
  "Améliorer boby": ["Travaux", "Améliorer boby", true],
  "Runs agentiques": ["Travaux", "Tâches autonomes"],
  "Tâches autonomes": ["Travaux", "Tâches autonomes"],
  "Ordres de travail": ["Travaux", "Ordres de travail", true],
  Routines: ["Travaux"],
  Studio: ["Travaux", "Studio", true],
  Catalogue: ["Bibliothèque"],
  Connecteurs: ["Bibliothèque", "Services connectés"],
  "Services connectés": ["Bibliothèque"],
  Packs: ["Bibliothèque"],
  Mémoire: ["Bibliothèque", "Ce que boby a appris"],
  "Ce que boby a appris": ["Bibliothèque"],
  Atelier: ["Bibliothèque", "Atelier", true],
};

/** Passe en mode Expert (bascule du pied) si on ne l'y est pas déjà. */
export async function expert(page) {
  await menu(page);
  const radio = page.getByRole("radio", { name: "Expert", exact: true });
  if ((await radio.getAttribute("aria-checked")) !== "true") await radio.click();
}

async function menu(page) {
  const burger = page.getByRole("button", { name: "Ouvrir le menu" });
  if ((await burger.isVisible()) && (await burger.getAttribute("aria-expanded")) !== "true") await burger.click();
}

/** Ouvre un écran par son libellé (ancien ou actuel) ; « Réglages » ouvre les réglages. */
export async function goTo(page, screen) {
  await menu(page);
  if (screen === "Réglages") return page.getByRole("button", { name: "Réglages", exact: true }).first().click();
  const [space, tab = screen, needsExpert] = ECRANS[screen] ?? (() => { throw new Error(`écran inconnu : ${screen}`); })();
  if (needsExpert) await expert(page);
  await page.getByRole("navigation", { name: "Espaces" }).getByRole("button", { name: space, exact: true }).click();
  if (tab !== space) {
    // Sur téléphone, le tiroir se referme seul quand on choisit un espace : les onglets sont dans l'écran.
    await page.getByRole("navigation", { name: "Écrans de l'espace" }).getByRole("button", { name: tab, exact: true }).click();
  }
}
