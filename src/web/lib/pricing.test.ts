// Audit UI 2026-08-10, P1 #8 — le compteur SESSION restait à $0.000 alors que
// TOKENS montait. Deux causes :
//   - le prompt utilisateur n'était jamais facturé (aucun tarif pour l'auteur
//     « user »), donc un tour dont les réponses n'étaient pas encore arrivées
//     coûtait 0 ;
//   - 3 des 7 agents du conseil (deepseek_api, grok_api, minimax) n'avaient
//     aucune entrée dans la table de tarifs → coût 0 en silence.

import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  AGENT_RATES,
  aggregateEstimatedCostsByUtcDay,
  costsByAuthor,
  formatEstimatedUsd,
  loadHistoricalCosts,
  messageCost,
  parseAgentBudget,
  parseSevenDayUsage,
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

  const juge = [prompt, msg({ id: "j", role: "judge", author_id: "codex", content: "" })];
  assert.equal(promptCost(juge), 100 * AGENT_RATES.codex!.input);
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

test("un coût positif inférieur à un centime ne s'affiche jamais comme zéro", () => {
  const paidCall = 0.004;
  const microCall = 0.0004;

  assert.equal(paidCall.toFixed(2), "0.00", "reproduction de l'ancien arrondi trompeur");
  assert.equal(formatEstimatedUsd(paidCall), "$0.0040");
  assert.notEqual(formatEstimatedUsd(microCall), "$0.000");
  assert.equal(formatEstimatedUsd(microCall), "$0.0004");
  assert.equal(formatEstimatedUsd(0.00001), "<$0.0001");
  assert.equal(formatEstimatedUsd(0), "$0.00");
  assert.equal(formatEstimatedUsd(1.234), "$1.23");

  const claudeShell = readFileSync(
    new URL("../components/claude/ClaudeShell.tsx", import.meta.url),
    "utf8",
  );
  const topbar = readFileSync(new URL("../components/Topbar.tsx", import.meta.url), "utf8");
  assert.match(claudeShell, /<Money amount=\{props\.sessionCost\} estimated\s*\/>/);
  assert.match(topbar, /formatEstimatedUsd\(sessionCost\)/);
  assert.doesNotMatch(claudeShell, /sessionCost\.toFixed\(3\)/);
  assert.doesNotMatch(topbar, /sessionCost\.toFixed\(3\)/);
});

test("l'agrégat 7j UTC somme toutes les conversations sans arrondir", () => {
  const messages = [
    msg({
      id: "u-archivee",
      conversation_id: "archivee",
      role: "user",
      author_id: "user",
      content: "x".repeat(400),
      created_at: "2026-09-01T23:59:59.000Z",
    }),
    msg({
      id: "a-archivee",
      conversation_id: "archivee",
      author_id: "claude",
      content: "y".repeat(800),
      created_at: "2026-09-01T23:59:59.500Z",
    }),
    msg({
      id: "u-active",
      conversation_id: "active",
      role: "user",
      author_id: "user",
      content: "z".repeat(400),
      created_at: "2026-09-02T00:00:00.000Z",
    }),
    msg({
      id: "a-active",
      conversation_id: "active",
      author_id: "codex",
      content: "w".repeat(800),
      created_at: "2026-09-02T00:00:01.000Z",
    }),
    msg({
      id: "trop-vieux",
      conversation_id: "ancienne",
      author_id: "claude",
      content: "q".repeat(8_000),
      created_at: "2026-08-26T23:59:59.999Z",
    }),
  ];

  const days = aggregateEstimatedCostsByUtcDay(
    messages,
    new Date("2026-09-02T12:00:00.000Z"),
  );

  assert.equal(days.length, 7);
  assert.deepEqual(days.map((day) => day.date), [
    "2026-08-27",
    "2026-08-28",
    "2026-08-29",
    "2026-08-30",
    "2026-08-31",
    "2026-09-01",
    "2026-09-02",
  ]);
  assert.equal(days[0]!.estimatedUsd, 0, "la borne basse UTC est exclusive du jour précédent");
  assert.equal(days[5]!.estimatedUsd, totalSessionCost(messages.slice(0, 2)));
  assert.equal(days[6]!.estimatedUsd, totalSessionCost(messages.slice(2, 4)));
  assert.ok(days[5]!.estimatedUsd > 0);
  assert.ok(days[6]!.estimatedUsd > 0);
});

test("un répondant d'un tour ultérieur ne renchérit pas rétroactivement un ancien prompt", () => {
  const firstTurn = [
    msg({
      id: "u-1",
      role: "user",
      author_id: "user",
      content: "a".repeat(400),
      created_at: "2026-09-01T10:00:00.000Z",
    }),
    msg({
      id: "a-1",
      author_id: "claude",
      content: "",
      created_at: "2026-09-01T10:00:01.000Z",
    }),
  ];
  const secondTurn = [
    msg({
      id: "u-2",
      role: "user",
      author_id: "user",
      content: "c".repeat(400),
      created_at: "2026-09-02T10:00:00.000Z",
    }),
    msg({
      id: "a-2",
      author_id: "codex",
      content: "",
      created_at: "2026-09-02T10:00:01.000Z",
    }),
  ];

  const days = aggregateEstimatedCostsByUtcDay(
    [...firstTurn, ...secondTurn],
    new Date("2026-09-02T12:00:00.000Z"),
  );

  assert.equal(days[5]!.estimatedUsd, 100 * AGENT_RATES.claude!.input);
  assert.equal(days[6]!.estimatedUsd, 100 * AGENT_RATES.codex!.input);
  assert.equal(
    days.reduce((total, day) => total + day.estimatedUsd, 0),
    totalSessionCost([...firstTurn, ...secondTurn]),
  );
  assert.deepEqual(costsByAuthor([...firstTurn, ...secondTurn]), {
    claude: 100 * AGENT_RATES.claude!.input,
    codex: 100 * AGENT_RATES.codex!.input,
  });
});

test("la réponse Usage 7j est validée avant affichage", () => {
  const days = aggregateEstimatedCostsByUtcDay(
    [],
    new Date("2026-09-02T12:00:00.000Z"),
  );
  const valid = {
    basis: "persisted_messages_estimate_v1",
    timezone: "UTC",
    days,
    totalEstimatedUsd: 0,
  };

  assert.deepEqual(parseSevenDayUsage(valid), valid);
  assert.equal(parseSevenDayUsage({ ...valid, timezone: "local" }), null);
  assert.equal(parseSevenDayUsage({ ...valid, days: days.slice(1) }), null);
  assert.equal(
    parseSevenDayUsage({ ...valid, totalEstimatedUsd: 1 }),
    null,
    "un total divergent ne doit pas être affiché",
  );
  assert.equal(
    parseSevenDayUsage({
      ...valid,
      days: days.map((day, index) => index === 0 ? { ...day, estimatedUsd: -1 } : day),
    }),
    null,
  );

  const defaultWindow = aggregateEstimatedCostsByUtcDay([]);
  assert.equal(defaultWindow.length, 7);
});

test("le plafond agents serveur et sa dépense sont validés avant d'être tracés", () => {
  const spend = [0, 0, 0, 0, 0, 1, 6];
  assert.deepEqual(parseAgentBudget({ dailyBudgetUsd: 5, agentCostsUsd: spend }), { capUsd: 5, agentCostsUsd: spend });
  assert.deepEqual(parseAgentBudget({ dailyBudgetUsd: 0, agentCostsUsd: spend }), { capUsd: 0, agentCostsUsd: spend });
  assert.equal(parseAgentBudget({ dailyBudgetUsd: -1, agentCostsUsd: spend }), null);
  assert.equal(parseAgentBudget({ dailyBudgetUsd: "5", agentCostsUsd: spend }), null);
  assert.equal(parseAgentBudget({ dailyBudgetUsd: Number.POSITIVE_INFINITY, agentCostsUsd: spend }), null);
  assert.equal(parseAgentBudget({ dailyBudgetUsd: 5, agentCostsUsd: spend.slice(1) }), null);
  assert.equal(parseAgentBudget({ dailyBudgetUsd: 5, agentCostsUsd: [...spend.slice(1), -1] }), null);
  assert.equal(parseAgentBudget({ dailyBudgetUsd: 5 }), null);
  assert.equal(parseAgentBudget(null), null);
  assert.equal(parseAgentBudget([]), null);
});
