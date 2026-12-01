import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseBuilder, wantsBuild, wantsChange } from "./build_intent.ts";

test("demande de fabrication : reconnue sans accents, pas une question sur le sujet", () => {
  for (const t of [
    "Crée-moi un site internet pour ma blanchisserie",
    "est ce que vous pouvez me creer un site internet la a vous 4",
    "Fais-moi un logiciel de facturation simple",
    "tu peux me faire une appli pour suivre mes chantiers ?",
    "Développe un jeu de morpion",
    "Génère une page d'accueil pour mon restaurant",
    "Build me a landing page",
    "Dessine-moi un logo pour ma boulangerie",
    "crée une courte vidéo animée avec mon slogan",
    "Fais-moi un devis en PDF pour une salle de bain",
  ]) assert.equal(wantsBuild(t), true, t);
  for (const t of [
    "Comment créer un site internet ?",
    "Explique-moi comment faire une application",
    "Quelle est la capitale du Japon ?",
    "Corrige ce texte",
    "Fais-moi un résumé de ce document",
    "Je crée mon entreprise, quel statut choisir ?",
    "",
  ]) assert.equal(wantsBuild(t), false, t);
});

test("suite d'une fabrication : une modification, pas une question ordinaire", () => {
  for (const t of ["Mets-le en vert", "Ajoute un bouton de contact", "change la couleur du titre", "Enlève la photo", "rends le titre plus grand", "Add a footer"])
    assert.equal(wantsChange(t), true, t);
  for (const t of ["Quelle est la capitale de la France ?", "Donne-moi une recette de crêpes", "Comment ajouter un bouton ?", "Merci, c'est parfait", ""])
    assert.equal(wantsChange(t), false, t);
});

test("chooseBuilder : l'IA qui a livré ne garde la main que pour une modification", () => {
  const team = [{ id: "claude", supportsAtelier: true }, { id: "codex", supportsAtelier: true }];
  assert.equal(chooseBuilder(team, "codex", "Mets-le en vert")?.id, "codex");
  assert.equal(chooseBuilder(team, "codex", "Quelle est la capitale de la France ?"), undefined);
  assert.equal(chooseBuilder(team, "codex", "Crée-moi un site pour ma boulangerie")?.id, "claude");
  assert.equal(chooseBuilder(team, undefined, "Mets-le en vert"), undefined);
});
