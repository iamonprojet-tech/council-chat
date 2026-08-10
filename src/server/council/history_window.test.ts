// Audit ticket unique 2026-08-10, #48 — LE problème d'origine : une session a
// atteint 1 989 505 tokens contre 1 000 000 au plafond, parce que l'historique
// entier repartait à chaque appel de modèle.

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import {
  DEFAULT_WINDOW,
  MODE_WINDOW,
  buildHistoryWindow,
  summarizeTurns,
  truncateTurn,
  windowForMode,
} from "./history_window.ts";
import type { ChatTurn } from "../connectors/types.ts";

const tour = (name: string, content: string): ChatTurn => ({
  role: name === "Vous" ? "user" : "assistant",
  name,
  content,
});

const total = (turns: ChatTurn[]): number => turns.reduce((n, t) => n + t.content.length, 0);

describe("fenêtre glissante d'historique (#48)", () => {
  it("un historique court passe intact", () => {
    const turns = [tour("Vous", "salut"), tour("Claude", "bonjour")];
    assert.deepEqual(buildHistoryWindow(turns), turns);
  });

  it("borne l'historique quel que soit le nombre de tours", () => {
    // 500 tours de 2 000 caractères = 1 000 000 de caractères, soit ~250 000
    // tokens PAR APPEL. C'est la situation qui a fait exploser la session.
    const turns = Array.from({ length: 500 }, (_, i) =>
      tour(i % 2 ? "Claude" : "Vous", `tour ${i} `.padEnd(2_000, "x")),
    );
    const avant = total(turns);
    const fenetre = buildHistoryWindow(turns);

    assert.ok(avant > 900_000, `précondition : historique volumineux (${avant})`);
    assert.ok(
      total(fenetre) <= DEFAULT_WINDOW.maxChars,
      `fenêtre à ${total(fenetre)} caractères, budget ${DEFAULT_WINDOW.maxChars}`,
    );
  });

  it("garde les tours les plus récents, qui portent la question en cours", () => {
    const turns = Array.from({ length: 60 }, (_, i) => tour("Vous", `message ${i}`));
    const fenetre = buildHistoryWindow(turns);
    const dernier = fenetre[fenetre.length - 1];
    assert.equal(dernier.content, "message 59");
  });

  it("condense les tours anciens au lieu de les jeter en silence", () => {
    const turns = Array.from({ length: 40 }, (_, i) => tour("Vous", `sujet numéro ${i}`));
    const fenetre = buildHistoryWindow(turns);
    const resume = fenetre[0];
    assert.equal(resume.name, "Résumé", "le fil ancien doit rester représenté");
    assert.match(resume.content, /sujet numéro 0/, "le premier échange ne doit pas disparaître");
  });

  it("coupe une bulle de run démesurée par le milieu, pas par la fin", () => {
    // Une bulle de run agentique accumule une ligne par appel d'outil : le
    // début porte l'objectif, la fin le résultat, le ventre ne sert à rien.
    const t = tour("🏗️ Moteur boby", `OBJECTIF: livrer X\n${"log ".repeat(50_000)}\nRÉSULTAT: livré`);
    const coupe = truncateTurn(t, 4_000);
    assert.ok(coupe.content.length <= 4_000, `coupé à ${coupe.content.length}`);
    assert.match(coupe.content, /OBJECTIF: livrer X/);
    assert.match(coupe.content, /RÉSULTAT: livré/);
    assert.match(coupe.content, /caractères coupés/);
  });

  it("un tour sous la limite n'est pas touché", () => {
    const t = tour("Claude", "réponse courte");
    assert.equal(truncateTurn(t, 4_000), t);
  });

  it("le résumé d'aucun tour est nul, pas un tour vide", () => {
    assert.equal(summarizeTurns([]), null);
  });

  it("un unique tour géant est coupé, jamais l'historique vidé", () => {
    // Cas limite : ne pas renvoyer un historique vide, qui ferait perdre au
    // modèle la question à laquelle il répond.
    const turns = [tour("Vous", "x".repeat(500_000))];
    const fenetre = buildHistoryWindow(turns);
    assert.ok(fenetre.length >= 1, "l'historique ne doit pas devenir vide");
    assert.ok(total(fenetre) <= DEFAULT_WINDOW.maxTurnChars + 200);
  });

  it("un plafond plus serré produit une fenêtre plus petite", () => {
    const turns = Array.from({ length: 200 }, (_, i) => tour("Vous", `m${i} `.padEnd(1_000, "y")));
    const large = buildHistoryWindow(turns, { ...DEFAULT_WINDOW, maxChars: 100_000 });
    const serre = buildHistoryWindow(turns, { ...DEFAULT_WINDOW, maxChars: 10_000 });
    assert.ok(
      total(serre) < total(large),
      `le plafond par mode doit mordre (${total(serre)} vs ${total(large)})`,
    );
    assert.ok(total(serre) <= 10_000);
  });
});

describe("plafond par mode (#48)", () => {
  it("le débat, qui multiplie les appels par 7, a le budget le plus serré", () => {
    const direct = windowForMode("direct");
    const debat = windowForMode("debate");
    const discussion = windowForMode("discussion");
    assert.ok(debat.maxChars < discussion.maxChars, "débat plus serré que discussion");
    assert.ok(discussion.maxChars < direct.maxChars, "discussion plus serrée que direct");
  });

  it("un mode inconnu retombe sur le défaut plutôt que sur zéro", () => {
    assert.deepEqual(windowForMode("mode-qui-nexiste-pas"), DEFAULT_WINDOW);
  });

  it("le réglage remplace la valeur par défaut du mode visé", () => {
    const w = windowForMode("debate", JSON.stringify({ debate: { maxChars: 15_000 } }));
    assert.equal(w.maxChars, 15_000);
    assert.equal(w.keepRecentTurns, 8, "les autres champs gardent la valeur du mode");
  });

  it("un réglage illisible ou absurde ne vide jamais l'historique", () => {
    assert.deepEqual(windowForMode("debate", "{ceci n'est pas du JSON"), MODE_WINDOW.debate);
    assert.equal(windowForMode("debate", JSON.stringify({ debate: { maxChars: 0 } })).maxChars,
      MODE_WINDOW.debate.maxChars);
    assert.equal(windowForMode("debate", JSON.stringify({ debate: { maxChars: -5 } })).maxChars,
      MODE_WINDOW.debate.maxChars);
  });
});
