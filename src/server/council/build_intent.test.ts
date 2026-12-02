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

test("une explication ou une négation laisse parler l’équipe, un impératif affirmatif garde son auteur", () => {
  const team = [{ id: "alice", supportsAtelier: true }, { id: "bob", supportsAtelier: true }];
  for (const demande of [
    "Peux-tu m’expliquer comment créer un site pour ma boutique ?",
    "Je voudrais savoir comment faire une appli",
    "Ne crée pas de site pour le moment, explique-moi le coût.",
    "Je ne veux pas créer de site.",
    "Je ne souhaite pas du tout créer un site.",
    "Ne crée plus de sites, je veux seulement une estimation.",
    "Ne pas créer une application pour le moment.",
    "Sans créer de site, donne-moi ton avis.",
    "Ne change rien, donne-moi ton avis sur le titre.",
    "N’ajoute pas de photo.",
    "Peux-tu m'expliquer comment modifier la couleur ?",
  ]) {
    assert.equal(wantsBuild(demande), false, demande);
    assert.equal(wantsChange(demande), false, demande);
    assert.equal(chooseBuilder(team, "bob", demande), undefined, demande);
  }
  for (const demande of ["Crée un site pour ma boutique.", "Ne change rien au logo. Crée un site pour ma boutique.", "Peux-tu créer une appli sans abonnement ?"])
    assert.equal(chooseBuilder(team, "bob", demande)?.id, "alice", demande);
  assert.equal(chooseBuilder(team, "bob", "Change la couleur du titre.")?.id, "bob");
  assert.equal(chooseBuilder(team, "bob", "Rends plus lisible le titre.")?.id, "bob");
});
