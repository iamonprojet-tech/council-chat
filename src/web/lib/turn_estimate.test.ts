// Audit ticket unique 2026-08-10, P2 #38 — aucune action coûteuse ne
// demandait confirmation, et rien n'annonçait le coût. Le mode débat multiplie
// les appels par 7 sans que l'UI l'ait jamais dit.

import { strict as assert } from "node:assert";
import { test } from "node:test";
import { AGENT_RATES } from "./pricing.ts";

import {
  CONFIRM_ABOVE_USD,
  callsForTurn,
  describeEngineTarget,
  describeEstimate,
  estimateTurnCost,
  needsCostConfirmation,
} from "./turn_estimate.ts";

const SEPT_AGENTS = ["claude", "codex", "gemini", "kimi", "deepseek_api", "grok_api", "minimax"];

test("un tour direct = un appel par participant", () => {
  assert.equal(callsForTurn("direct", 7, 2), 7);
});

test("Boby compte le routeur en plus des participants", () => {
  assert.equal(callsForTurn("boby", 7, 2), 8);
});

test("le débat multiplie par 3 et ajoute le juge", () => {
  assert.equal(callsForTurn("debate", 7, 2), 22);
});

test("la discussion borne le total de prises de parole au plafond demandé", () => {
  assert.equal(callsForTurn("discussion", 7, 5), 5);
  // Un maxRounds absurde ne doit pas produire zéro appel.
  assert.equal(callsForTurn("discussion", 3, 0), 1);
});

test("la discussion chiffre les deux critiques quand Claude et Codex participent", () => {
  const e = estimateTurnCost({
    mode: "discussion",
    participantIds: ["claude", "codex", "gemini"],
    maxRounds: 5,
    promptChars: 100,
    historyChars: 0,
  });
  assert.equal(e.calls, 7);
});

test("le mode Projet annonce exactement les appels du planner council", () => {
  assert.equal(callsForTurn("projet", 1, 1), 1);
  assert.equal(callsForTurn("projet", 2, 1), 3);
  assert.equal(callsForTurn("projet", 3, 1), 4);
  assert.equal(callsForTurn("projet", 7, 1), 4);
  const projet = describeEstimate({ calls: 4, usd: 0.42 }, "projet");
  assert.match(projet, /préparer un plan \(4 réponses\).*réalisera le travail.*reliront/);
  assert.match(projet, /environ 0,42/);
  assert.doesNotMatch(projet, /appels? de modèle|quota|agentique|moteur/i, "aucun mot technique dans la confirmation");
  assert.match(describeEstimate({ calls: 1, usd: null, subscription: true }, "projet"), /Une IA va d'abord préparer un plan.*abonnements, le coût exact n'est pas connu/);
});

test("sans participant, il n'y a rien à estimer", () => {
  const e = estimateTurnCost({
    mode: "debate", participantIds: [], maxRounds: 3, promptChars: 500, historyChars: 0,
  });
  assert.deepEqual(e, { calls: 0, usd: 0 });
});

test("le coût croît avec l'historique renvoyé à chaque appel", () => {
  const base = {
    mode: "direct" as const,
    participantIds: ["claude"], models: { claude: "claude-opus-5-5" },
    maxRounds: 1,
    promptChars: 400,
  };
  const court = estimateTurnCost({ ...base, historyChars: 1_000 });
  const long = estimateTurnCost({ ...base, historyChars: 400_000 });
  assert.ok(long.usd! > court.usd! * 10, "un historique 400× plus long doit se voir");
});

test("un débat à 7 agents sur un long historique dépasse le seuil de confirmation", () => {
  // Le cas qui a motivé le ticket : personne n'avait demandé 22 appels.
  const e = estimateTurnCost({
    mode: "debate",
    participantIds: SEPT_AGENTS,
    maxRounds: 3,
    promptChars: 800,
    historyChars: 200_000,
  });
  assert.equal(e.calls, 22);
  assert.ok(needsCostConfirmation(e), `coût ${e.usd}, seuil $${CONFIRM_ABOVE_USD}`);
  assert.match(describeEstimate(e, "debate"), /22 appels/);
});

test("un simple bonjour en direct ne demande pas confirmation", () => {
  const e = estimateTurnCost({
    mode: "direct", participantIds: ["claude"], maxRounds: 1, promptChars: 20, historyChars: 0,
  });
  assert.equal(needsCostConfirmation(e), false, "le garde-fou ne doit pas gêner l'usage courant");
});

test("la confirmation Projet nomme la cible ou annonce l'auto-création", () => {
  assert.match(describeEngineTarget("Ancien smoke test"), /projet existant.*Ancien smoke test/);
  assert.match(describeEngineTarget(null), /nouveau projet sera créé.*Aucun projet existant ne sera touché/);
});

test("la confirmation de coût parle français : devise à la française, mode en clair", () => {
  const msg = describeEstimate({ calls: 3, usd: 0.034 } as never, "debate");
  assert.match(msg, /environ 0,03/);
  assert.doesNotMatch(msg, /~\$|« debate »/);
});

test("coût inconnu : seuls les tours lourds demandent confirmation", () => {
  // Ancienne équipe Claude/Codex/Gemini/Kimi : 700 × (15+10+5+4)/4 / 1e6 = 0,00595 USD/appel sans entrée.
  const oldPerCall = 700 * (15 + 10 + 5 + 4) / 4 / 1e6;
  assert.ok(16 * oldPerCall < CONFIRM_ABOVE_USD);
  assert.ok(17 * oldPerCall >= CONFIRM_ABOVE_USD);
  for (const calls of [0, 1, 2, 5, 11, 16]) assert.equal(needsCostConfirmation({ calls, usd: null }), false, `${calls} appels ordinaires`);
  for (const calls of [17, 30]) assert.equal(needsCostConfirmation({ calls, usd: null }), true, `${calls} appels lourds`);
  assert.equal(needsCostConfirmation({ calls: 1, usd: 0.1 }), true);
  assert.equal(needsCostConfirmation({ calls: 30, usd: 0.099 }), false);
});

test("Boby avec l’équipe cloud par défaut conserve un envoi sans confirmation", () => {
  const participantIds = ["claude", "codex", "gemini", "kimi", "deepseek_api", "grok_api", "perplexity", "mistral_api", "qwen_api", "glm_api"];
  const e = estimateTurnCost({ mode: "boby", participantIds, maxRounds: 2, promptChars: 100, historyChars: 0 });
  // Reproduction arithmétique de la grille précédente, sans la réutiliser en production.
  const oldUsd = 11 * participantIds.reduce((sum, id) => sum + 25 * AGENT_RATES[id]!.input + 700 * AGENT_RATES[id]!.output, 0) / participantIds.length;
  assert.ok(oldUsd < CONFIRM_ABOVE_USD);
  assert.equal(e.calls, 11);
  assert.equal(e.usd, null);
  assert.equal(needsCostConfirmation(e), false);
});
