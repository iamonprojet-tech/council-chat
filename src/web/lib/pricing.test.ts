// Audit UI 2026-08-10, P1 #8 — le compteur SESSION restait à $0.000 alors que
// TOKENS montait. Deux causes :
//   - le prompt utilisateur n'était jamais facturé (aucun tarif pour l'auteur
//     « user »), donc un tour dont les réponses n'étaient pas encore arrivées
//     coûtait 0 ;
//   - 3 des 7 agents du conseil (deepseek_api, grok_api, minimax) n'avaient
//     aucune entrée dans la table de tarifs → coût 0 en silence.

import { strict as assert } from "node:assert";
import { test } from "node:test";

import {
  AGENT_RATES,
  costsByAuthor,
  loadHistoricalCosts,
  messageCost,
  promptCost,
  totalSessionCost,
  totalTokenCount,
} from "./pricing.ts";
import type { Message } from "./types.ts";

function msg(over: Partial<Message>): Message {
  return {
    id: over.id ?? "m1",
    conversation_id: "c1",
    role: "assistant",
    author_id: "claude",
    author_name: "Claude",
    tier: 1,
    round: 0,
    content: "x".repeat(400),
    status: "done",
    meta: {},
    created_at: "2026-08-10T00:00:00.000Z",
    ...over,
  } as Message;
}

test("un prompt utilisateur seul coûte plus que zéro", () => {
  // Le symptôme rapporté : TOKENS > 0 mais SESSION à $0.000.
  const messages = [msg({ role: "user", author_id: "user", content: "x".repeat(60) })];

  assert.ok(totalTokenCount(messages) > 0, "précondition : des tokens sont comptés");
  assert.ok(totalSessionCost(messages) > 0, "un coût non nul doit être affiché");
});

test("le prompt est facturé une fois par agent qui répond", () => {
  const prompt = msg({ id: "u", role: "user", author_id: "user", content: "x".repeat(400) });
  const un = [prompt, msg({ id: "a", author_id: "claude", content: "" })];
  const deux = [
    prompt,
    msg({ id: "a", author_id: "claude", content: "" }),
    msg({ id: "b", author_id: "codex", content: "" }),
  ];

  const coutUn = promptCost(un);
  const coutDeux = promptCost(deux);

  assert.ok(coutUn > 0);
  assert.ok(
    coutDeux > coutUn,
    "diffuser le même prompt à 2 agents doit coûter plus qu'à 1",
  );
});

test("tous les agents du conseil en production sont tarifés", () => {
  // Les 7 auteurs réellement présents en base de prod.
  for (const id of ["claude", "codex", "deepseek_api", "gemini", "grok_api", "kimi", "minimax"]) {
    assert.ok(AGENT_RATES[id], `tarif manquant pour ${id}`);
    assert.ok(AGENT_RATES[id].output > 0, `tarif de sortie nul pour ${id}`);
  }
});

test("un connecteur inconnu retombe sur un tarif non nul", () => {
  const cost = messageCost(msg({ author_id: "connecteur-jamais-vu" }));
  assert.ok(cost > 0, "un agent non tarifé ne doit pas paraître gratuit");
});

test("la somme par agent recompose le total de session", () => {
  const messages = [
    msg({ id: "u", role: "user", author_id: "user", content: "x".repeat(200) }),
    msg({ id: "a", author_id: "claude", content: "y".repeat(800) }),
    msg({ id: "b", author_id: "minimax", content: "z".repeat(600) }),
  ];

  const parAgent = Object.values(costsByAuthor(messages)).reduce((a, b) => a + b, 0);

  assert.ok(
    Math.abs(parAgent - totalSessionCost(messages)) < 1e-12,
    `détail ${parAgent} ≠ total ${totalSessionCost(messages)}`,
  );
});

test("un message en erreur n'est pas facturé", () => {
  assert.equal(messageCost(msg({ status: "error" })), 0);
});

// Audit ticket unique 2026-08-10, P2 #39 — le coût affiché ne bougeait pas
// pendant une génération : `messageCost` ne comptait QUE les messages
// `status === "done"`. Les tokens d'un message en cours de streaming sont
// pourtant déjà produits et déjà facturés par le fournisseur ; le compteur
// sautait donc d'un coup à la fin du tour.
test("un message en cours de streaming coûte déjà quelque chose", () => {
  const enCours = msg({ status: "streaming", content: "y".repeat(4000) });
  assert.ok(
    messageCost(enCours) > 0,
    "le coût doit suivre la génération, pas apparaître à la fin",
  );
});

test("le coût d'un message croît avec le contenu déjà streamé", () => {
  const debut = messageCost(msg({ status: "streaming", content: "y".repeat(400) }));
  const milieu = messageCost(msg({ status: "streaming", content: "y".repeat(4000) }));
  assert.ok(milieu > debut, `${milieu} doit dépasser ${debut}`);
});

test("un message vide ou en erreur ne coûte rien", () => {
  assert.equal(messageCost(msg({ status: "streaming", content: "" })), 0);
  assert.equal(messageCost(msg({ status: "error", content: "boom" })), 0);
});

test("la semaine fictive historique est migrée vers zéro", () => {
  assert.deepEqual(
    loadHistoricalCosts(JSON.stringify([0.12, 0.45, 0.88, 0.35, 1.22, 0.64, 0])),
    [0, 0, 0, 0, 0, 0, 0],
  );
  assert.deepEqual(loadHistoricalCosts(null), [0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(loadHistoricalCosts("not-json"), [0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(loadHistoricalCosts(JSON.stringify([0, 0, 0, 0, 0, 0, 1.25])), [0, 0, 0, 0, 0, 0, 1.25]);
});

test("les diagnostics d'erreur ne gonflent pas le compteur de tokens", () => {
  const messages = [
    msg({ id: "u", role: "user", status: "done", content: "question" }),
    msg({ id: "e", role: "assistant", status: "error", content: "x".repeat(4_000) }),
  ];
  assert.equal(totalTokenCount(messages), 2);
});
