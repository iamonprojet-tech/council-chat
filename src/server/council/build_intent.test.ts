import assert from "node:assert/strict";
import { test } from "node:test";
import { wantsBuild } from "./build_intent.ts";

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
