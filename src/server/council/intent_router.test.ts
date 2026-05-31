// P2 v1 — Tests du routing par intention.

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { routeIntent } from "./intent_router.ts";

describe("routeIntent", () => {
  it("planification → boss", () => {
    assert.equal(routeIntent("Conçois un plan / roadmap pour le projet X").mode, "boss");
  });
  it("comparaison/décision → debate", () => {
    assert.equal(routeIntent("Faut-il choisir Postgres ou SQLite ? compare").mode, "debate");
  });
  it("exploration → discussion", () => {
    assert.equal(routeIntent("Brainstorm des idées pour le naming").mode, "discussion");
  });
  it("action → direct", () => {
    assert.equal(routeIntent("Envoie un message Telegram et commit le fix").mode, "direct");
  });
  it("pas de signal → direct par défaut, confidence 0", () => {
    const r = routeIntent("Bonjour");
    assert.equal(r.mode, "direct");
    assert.equal(r.confidence, 0);
  });
  it("confidence croît avec le nombre de mots-clés (borné à 1)", () => {
    const r = routeIntent("compare, versus, faut-il, lequel, décide");
    assert.ok(r.confidence > 0 && r.confidence <= 1);
  });

  // Colonne OS — kind answer vs act
  it("kind=act sur une requête d'action/build", () => {
    assert.equal(routeIntent("crée un fichier README et commit").kind, "act");
    assert.equal(routeIntent("corrige le bug dans auth.ts").kind, "act");
    assert.equal(routeIntent("déploie l'app").kind, "act");
  });
  it("kind=answer sur une question/conseil", () => {
    assert.equal(routeIntent("c'est quoi la différence entre X et Y ?").kind, "answer");
    assert.equal(routeIntent("que penses-tu de cette archi ?").kind, "answer");
    assert.equal(routeIntent("Bonjour").kind, "answer");
  });
  // Fix review : questions contenant un verbe d'action → answer (pas act).
  it("kind=answer sur une question MÊME avec un verbe d'action", () => {
    assert.equal(routeIntent("Explique comment créer un test unitaire en Python").kind, "answer");
    assert.equal(routeIntent("Pourquoi devrait-on refactoriser ce code ?").kind, "answer");
    assert.equal(routeIntent("Comment implémenter un cache LRU ?").kind, "answer");
    assert.equal(routeIntent("faut-il déployer maintenant ?").kind, "answer");
    assert.equal(routeIntent("Je veux refactoriser ce code, quels risques ?").kind, "answer");
  });
  it("kind=act sur un impératif clair sans marqueur de question", () => {
    assert.equal(routeIntent("crée le fichier config.json").kind, "act");
    assert.equal(routeIntent("corrige le bug et ouvre une pr").kind, "act");
  });
});
