import { strict as assert } from "node:assert";
import { test } from "node:test";

import { SPACES } from "./shell_v2.ts";
import { commaCodeOf, filterByTitle, isStopShortcut, simpleCost, spaceLabel, spaceTabs, v3Entries, v3Heading, requestTitle, paletteActions } from "./shell_v3.ts";

const travaux = SPACES.find((s) => s.id === "travaux")!;

test("spaceLabel : « Discuter » devient « Discussions », le reste ne change pas", () => {
  assert.deepEqual(SPACES.map(spaceLabel), ["Accueil", "À valider", "Discussions", "Travaux", "Bibliothèque"]);
});

test("v3Entries : la machinerie seulement en Expert, sauf l'écran où l'on est", () => {
  const simple = v3Entries(travaux, false, false, "projects").map((e) => e.nav);
  assert.deepEqual(simple, ["projects", "bureau", "agentic-runs", "routines"]);
  assert.equal(v3Entries(travaux, false, false, "projects").find((e) => e.nav === "agentic-runs")?.label, "Tâches autonomes");
  const expert = v3Entries(travaux, false, true, "projects").map((e) => e.nav);
  assert.deepEqual(expert, ["projects", "bureau", "engine-runs", "agentic-runs", "workorders", "routines", "editor"]);
  assert.ok(v3Entries(travaux, false, false, "editor").some((e) => e.nav === "editor"));
});

test("spaceTabs : des onglets seulement pour un espace à plusieurs écrans", () => {
  assert.deepEqual(spaceTabs("chats", false, false).map((e) => e.label), ["Discussions", "Assistants"]);
  assert.deepEqual(spaceTabs("settings", false, false), []);
  assert.deepEqual(spaceTabs("home", false, false).map((e) => e.label), ["Tableau de bord", "Ma journée"]);
  assert.equal(spaceTabs("marketplace", true, false).some((e) => e.nav === "packs"), true);
  assert.equal(spaceTabs("marketplace", false, false).some((e) => e.nav === "packs"), false);
});

test("filterByTitle : sans casse ni accents, tous les mots, vide = tout", () => {
  const items = [{ title: "Devis Lefèvre" }, { title: "Relance facture F-118" }, { title: "Été : planning" }];
  assert.deepEqual(filterByTitle(items, ""), items);
  assert.deepEqual(filterByTitle(items, "  "), items);
  assert.deepEqual(filterByTitle(items, "lefevre"), [items[0]]);
  assert.deepEqual(filterByTitle(items, "ETE"), [items[2]]);
  assert.deepEqual(filterByTitle(items, "relance 118"), [items[1]]);
  assert.deepEqual(filterByTitle(items, "relance devis"), []);
});

test("v3Heading : la barre d'outils dit les mêmes noms que la navigation", () => {
  assert.deepEqual(v3Heading("agentic-runs", { title: "Travaux", sub: "Runs agentiques" }), { title: "Travaux", sub: "Tâches autonomes" });
  assert.deepEqual(v3Heading("chats", { title: "Discuter", sub: "Direct" }), { title: "Discussions", sub: "Direct" });
  assert.deepEqual(v3Heading("projects", { title: "Travaux", sub: "Projets" }), { title: "Travaux", sub: "Projets" });
});

test("simpleCost : rien à zéro, une fraction de centime n'est jamais « 0,00 $ »", () => {
  assert.equal(simpleCost(0), null);
  assert.equal(simpleCost(Number.NaN), null);
  assert.equal(simpleCost(0.004), "moins de 0,01 $");
  assert.match(simpleCost(0.084) ?? "", /^0,08\s\$$/u);
});

test("requestTitle : la première ligne de la demande, jamais « Conseil 16:13 »", () => {
  assert.equal(requestTitle("Relancer M. Lefèvre pour la facture F-118\nMerci"), "Relancer M. Lefèvre pour la facture F-118");
  assert.equal(requestTitle("/search  prix du chêne"), "prix du chêne");
  assert.equal(requestTitle("## Devis"), "Devis");
  assert.equal(requestTitle("   "), "Nouvelle demande");
  const long = requestTitle("Préparer un devis détaillé pour la cuisine de Madame Garnier avec trois variantes de bois");
  assert.ok(long.length <= 61 && long.endsWith("…"));
  assert.equal(long, "Préparer un devis détaillé pour la cuisine de Madame…");
});

test("raccourcis : la virgule et le point suivent le clavier (AZERTY comme QWERTY)", () => {
  assert.equal(commaCodeOf(new Map([["KeyM", ","], ["Comma", ";"], ["Period", ":"]])), "KeyM"); // clavier français
  assert.equal(commaCodeOf(new Map([["Comma", ","], ["Period", "."]])), "Comma");
  assert.equal(commaCodeOf(null), "Comma"); // navigateur sans carte du clavier
  const k = { metaKey: true, ctrlKey: false, shiftKey: true };
  assert.equal(isStopShortcut({ ...k, code: "Period", key: ">" }), true); // QWERTY
  assert.equal(isStopShortcut({ ...k, code: "Comma", key: "." }), true); // AZERTY : Maj + « ; »
  assert.equal(isStopShortcut({ ...k, code: "Comma", key: "<" }), false);
  assert.equal(isStopShortcut({ ...k, shiftKey: false, code: "Period", key: "." }), false);
});

test("paletteActions : le libellé dit ce qui va arriver, selon le mode et le thème", () => {
  assert.deepEqual(paletteActions(false, false).map((a) => a.label), ["Nouvelle demande", "Passer en mode Expert", "Thème sombre", "Ouvrir les réglages"]);
  assert.deepEqual(paletteActions(true, true).map((a) => a.label), ["Nouvelle demande", "Passer en mode Simple", "Thème clair", "Ouvrir les réglages"]);
});

test("v3Heading : « Le bureau » garde le titre Travaux", () => {
  assert.deepEqual(v3Heading("bureau", { title: "Le bureau", sub: "Mardi 1 décembre, 15 h 52" }), { title: "Travaux", sub: "Le bureau" });
});
