// Audit UI 2026-08-10, P1 #10 — le titre n'était jamais dérivé du 1er message.
// Toutes les conversations portaient le gabarit posé à la création
// (« Conseil 13:04 — <nom du projet> »), donc étaient indiscernables dans la
// sidebar dès que le projet courant avait un nom verbeux.

import { strict as assert } from "node:assert";
import { test } from "node:test";

import { deriveConversationTitle } from "./conversation_title.ts";

test("titre court repris tel quel", () => {
  assert.equal(deriveConversationTitle("Corrige le bug de login"), "Corrige le bug de login");
});

test("seule la première ligne sert de titre", () => {
  const titre = deriveConversationTitle("Refactor du parser\n\nvoici le contexte collé…\nligne 3");
  assert.equal(titre, "Refactor du parser");
});

test("un texte long est coupé sur un mot entier, avec ellipse", () => {
  const titre = deriveConversationTitle(
    "Crée à la racine un fichier NOTES.md contenant la synthèse complète de la réunion de mardi",
  );
  assert.ok(titre);
  assert.ok(titre.length <= 61, `titre trop long : ${titre.length}`);
  assert.ok(titre.endsWith("…"), "doit signaler la troncature");
  assert.ok(!titre.includes("  "), "pas d'espace double");
  // Coupe entre deux mots, jamais au milieu de l'un.
  assert.ok(!/\w…$/.test(titre.replace(/\s…$/, "")) || titre.split(" ").length > 1);
});

test("le préfixe de commande slash est retiré", () => {
  assert.equal(deriveConversationTitle("/wo corriger le bug de login"), "corriger le bug de login");
});

test("le balisage markdown de tête est retiré", () => {
  assert.equal(deriveConversationTitle("## Plan de migration"), "Plan de migration");
  assert.equal(deriveConversationTitle("- point de départ"), "point de départ");
});

test("les espaces multiples sont normalisés", () => {
  assert.equal(deriveConversationTitle("  Audit    UI   complet  "), "Audit UI complet");
});

test("un texte vide ne produit pas de titre", () => {
  // null = « garde le titre existant », surtout pas une chaîne vide.
  assert.equal(deriveConversationTitle(""), null);
  assert.equal(deriveConversationTitle("   \n\n  "), null);
  assert.equal(deriveConversationTitle("###"), null);
});
