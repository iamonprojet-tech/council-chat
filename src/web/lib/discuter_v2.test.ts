import { strict as assert } from "node:assert";
import { test } from "node:test";

import type { ConsensusCard } from "./consensus_card.ts";
import { consensusView, councilNote, councilRound, councilView, errorCause, failedReply, formatElapsed, groupTurns, judgeName, messageTime, pauseAlert, progressText, recordedCast, relaunchCost, roundBreak, routeCost, routeLabel, spokenElapsed } from "./discuter_v2.ts";
import type { Message } from "./types.ts";

let seq = 0;
function msg(over: Partial<Message>): Message {
  seq += 1;
  return {
    id: `m${seq}`, conversation_id: "c1", role: "assistant", author_id: "claude", author_name: "Claude",
    tier: 1, round: 1, content: "texte", status: "done", meta: {}, thinking: null,
    created_at: "2026-10-14T08:05:00.000Z", ...over,
  };
}

test("groupTurns : un tour par demande, les réponses à la suite", () => {
  const orphan = msg({ role: "system", author_id: "system" });
  const u1 = msg({ role: "user", author_id: "user" });
  const a1 = msg({});
  const u2 = msg({ role: "user", author_id: "user" });
  const turns = groupTurns([orphan, u1, a1, u2]);
  assert.deepEqual(turns.map((t) => [t.key, t.user ? t.user.id : null, t.replies.map((r) => r.id)]), [
    [orphan.id, null, [orphan.id]],
    [u1.id, u1.id, [a1.id]],
    [u2.id, u2.id, []],
  ]);
  assert.deepEqual(groupTurns([]), []);
});

test("councilView : tour simple sans synthèse ni lecture de consensus", () => {
  assert.equal(councilView([msg({}), msg({ author_id: "gemini", author_name: "Gemini" })]), null);
});

test("councilView : débat complet, synthèse du juge, avis par IA, juge ouvert", () => {
  const c1 = msg({ author_id: "claude", round: 1 });
  const g1 = msg({ author_id: "gemini", author_name: "Gemini", round: 1 });
  const note = msg({ author_id: "council", author_name: "Council", round: 1, content: "Consensus du council" });
  const c2 = msg({ author_id: "claude", round: 2 });
  const g2 = msg({ author_id: "gemini", author_name: "Gemini", round: 2 });
  const sys = msg({ role: "system", author_id: "system", round: 0 });
  const synth = msg({ role: "judge", author_id: "claude", author_name: "Claude (juge)", round: 3 });
  const search = msg({ author_id: "perplexity", author_name: "Perplexity", round: 0 });
  const v = councilView([c1, g1, note, c2, g2, sys, synth, search]);
  assert.ok(v);
  assert.equal(v.synthesis, synth);
  assert.equal(v.note, note);
  assert.deepEqual(v.opinions.map((o) => [o.authorId, o.name, o.judge, o.messages.map((m) => m.id)]), [
    ["claude", "Claude", true, [c1.id, c2.id]],
    ["gemini", "Gemini", false, [g1.id, g2.id]],
  ]);
  assert.deepEqual(v.rest, [sys, search], "une recherche après le débat n'est pas un avis");
  assert.equal(v.current, "claude");
  assert.equal(judgeName(synth), "Claude");
});

test("councilView : débat en cours, l'onglet suit la dernière IA ; juge absent des avis", () => {
  const note = msg({ author_id: "council", round: 1 });
  const g2 = msg({ author_id: "gemini", round: 2 });
  assert.equal(councilView([note, g2])!.current, "gemini");
  assert.equal(councilView([note])!.current, null);
  const synth = msg({ role: "judge", author_id: "kimi", author_name: "Kimi (juge)", round: 3 });
  const v = councilView([g2, synth])!;
  assert.equal(v.note, null);
  assert.equal(v.current, "gemini");
  assert.equal(v.opinions[0].judge, false);
  assert.equal(judgeName(synth), "Kimi", "le nom vient de l'auteur réel de la synthèse");
  // Une vérification (rôle juge hors round 3) n'est pas une synthèse.
  assert.equal(councilView([msg({ role: "judge", author_id: "verify-codex", round: 0 })]), null);
});

test("roundBreak : repère seulement quand le round change dans le tour", () => {
  const r = [msg({ round: 1 }), msg({ round: 1 }), msg({ round: 2 }), msg({ round: 0 })];
  assert.deepEqual(r.map((_, i) => roundBreak(r, i)), [false, false, true, false]);
});

function card(over: Partial<ConsensusCard>): ConsensusCard {
  return {
    tone: "agree", title: "Accord unanime confirmé", blockers: [],
    reviewers: [
      { reviewerId: "claude", verdict: "AGREE", error: null, summary: "" },
      { reviewerId: "codex", verdict: "AGREE", error: null, summary: "" },
    ],
    ...over,
  };
}

test("consensusView : accord, désaccord sur un ou plusieurs points, non résolu", () => {
  assert.deepEqual(consensusView(card({})), {
    heading: "Les 2 IA sont d’accord",
    points: [],
    verdicts: [{ id: "claude", text: "Claude : d’accord" }, { id: "codex", text: "Codex : d’accord" }],
  });
  const reviewers: ConsensusCard["reviewers"] = [
    { reviewerId: "claude", verdict: "DISAGREE", error: null, summary: "" },
    { reviewerId: "codex", verdict: null, error: "délai", summary: "" },
  ];
  assert.equal(consensusView(card({ tone: "disagree", blockers: ["Humidité du bois"], reviewers })).heading, "Un point les divise");
  assert.equal(consensusView(card({ tone: "disagree", blockers: ["a", "b"] })).heading, "2 points les divisent");
  assert.equal(consensusView(card({ tone: "disagree" })).heading, "Les IA ne sont pas d’accord");
  const unresolved = consensusView(card({
    tone: "unresolved", title: "Accord non résolu",
    reviewers: [...reviewers, { reviewerId: "codex", verdict: null, error: null, summary: "" }],
  }));
  assert.equal(unresolved.heading, "Accord non résolu");
  assert.deepEqual(unresolved.verdicts.map((v) => v.text), ["Claude : en désaccord", "Codex : indisponible (délai)", "Codex : avis invalide"]);
});

test("messageTime : heure locale, minutes sur deux chiffres", () => {
  const d = new Date(2026, 9, 14, 8, 5);
  assert.equal(messageTime(d.toISOString()), "à 8 h 05");
});

test("routeLabel : le nom du mode ; le nombre d'IA", () => {
  assert.equal(routeLabel("boby", 3), "boby choisit, 3 IA");
  assert.equal(routeLabel("debate", 2), "Débat, 2 IA");
});

test("routeCost : l'estimation existante, rien sans participant", () => {
  const base = { mode: "debate" as const, maxRounds: 4, promptChars: 0, historyChars: 0 };
  assert.equal(routeCost({ ...base, participantIds: [] }), null);
  assert.equal(routeCost({ ...base, mode: "direct", participantIds: ["mock"] }), "coût inconnu");
  // Alias non résolu : aucun tarif emprunté à un autre modèle.
  assert.equal(routeCost({ ...base, participantIds: ["claude", "claude", "claude"] }), "abonnement · coût non mesuré");
});

test("progressText : tour du débat, qui répond, sans jargon", () => {
  const streaming = msg({ status: "streaming" });
  const done = msg({ author_id: "codex", author_name: "Codex" });
  assert.equal(progressText(null, []), "boby prépare la réponse");
  assert.equal(progressText(null, [streaming]), "Claude répond");
  assert.equal(progressText({ round: 1, total: 3 }, [streaming, msg({ author_name: "Gemini", status: "pending" }), done]), "1er tour · 2 IA répondent");
  assert.equal(progressText({ round: 2, total: 3 }, [done]), "2e tour · boby prépare la réponse");
  // Discussion ouverte : un seul « tour » sans nombre d'IA, on ne l'annonce pas.
  assert.equal(progressText({ round: 1, total: 0 }, [streaming]), "Claude répond");
});

test("formatElapsed : secondes, puis minutes, puis heures", () => {
  assert.equal(formatElapsed(0), "0 s");
  assert.equal(formatElapsed(12), "12 s");
  assert.equal(formatElapsed(65), "1 min 05");
  assert.equal(formatElapsed(3600 + 120), "1 h 02");
});

test("spokenElapsed : la même durée en toutes lettres, accordée, pour les lecteurs d'écran", () => {
  assert.equal(spokenElapsed(1), "1 seconde");
  assert.equal(spokenElapsed(12), "12 secondes");
  assert.equal(spokenElapsed(60), "1 minute");
  assert.equal(spokenElapsed(65), "1 minute 5 secondes");
  assert.equal(spokenElapsed(125), "2 minutes 5 secondes");
  assert.equal(spokenElapsed(3600 + 120), "1 heure 2 minutes");
});

test("recordedCast : rejoue l'équipe et le juge enregistrés, refuse une IA devenue indisponible", () => {
  const up = (id: string): boolean => id !== "gemini";
  assert.equal(recordedCast(msg({ role: "user", meta: {} }), up), null);
  assert.equal(recordedCast(msg({ role: "user", meta: { participant_ids: [] } }), up), null);
  assert.deepEqual(recordedCast(msg({ role: "user", meta: { participant_ids: ["claude", "codex"], judge_id: "codex" } }), up),
    { participantIds: ["claude", "codex"], judgeId: "codex", unavailable: [], mode: undefined, maxRounds: undefined });
  // Un juge hors de l'équipe n'est pas repris : l'envoi prend la première IA.
  assert.deepEqual(recordedCast(msg({ role: "user", meta: { participant_ids: ["claude"], judge_id: "codex" } }), up),
    { participantIds: ["claude"], judgeId: undefined, unavailable: [], mode: undefined, maxRounds: undefined });
  assert.deepEqual(recordedCast(msg({ role: "user", meta: { participant_ids: ["claude", "gemini", 3] } }), up),
    { participantIds: ["claude"], judgeId: undefined, unavailable: ["gemini"], mode: undefined, maxRounds: undefined });
  // Le mode et le plafond d'une discussion enregistrés sont repris ; un mode inconnu est ignoré.
  const cast = recordedCast(msg({ role: "user", meta: { participant_ids: ["claude"], mode: "discussion", max_rounds: 6 } }), up);
  assert.equal(cast?.mode, "discussion");
  assert.equal(cast?.maxRounds, 6);
  const odd = recordedCast(msg({ role: "user", meta: { participant_ids: ["claude"], mode: "inconnu", max_rounds: "6" } }), up);
  assert.equal(odd?.mode, undefined);
  assert.equal(odd?.maxRounds, undefined);
});

test("relaunchCost : la demande et l'historique qui la précède seulement, au prix du choix", () => {
  const u1 = msg({ role: "user", content: "a".repeat(4_000) });
  const a1 = msg({ content: "b".repeat(4_000) });
  const u2 = msg({ role: "user", content: "Quel délai ?" });
  const a2 = msg({ content: "c".repeat(400_000) });
  const all = [u1, a1, u2, a2];
  const solo = { mode: "direct" as const, participantIds: ["claude"] };
  assert.equal(relaunchCost(all, u2, solo), routeCost({ ...solo, maxRounds: 0, promptChars: u2.content.length, historyChars: 8_000 }));
  // Ce qui suit la demande (a2) ne compte pas : la variante est coupée avant elle.
  assert.equal(relaunchCost(all, u2, solo), relaunchCost([u1, a1, u2], u2, solo));
  const debate = { mode: "debate" as const, participantIds: ["claude", "gemini", "codex"] };
  assert.equal(relaunchCost(all, u2, debate), "abonnement · coût non mesuré");
  assert.equal(relaunchCost(all, u2, { mode: "direct", participantIds: [] }), null);
});

test("errorCause : la cause en clair, le détail technique à part, sans pictogramme", () => {
  assert.deepEqual(errorCause("⚠️ Claude n'a pas répondu à temps. Réessayez."), { cause: "Claude n'a pas répondu à temps. Réessayez.", detail: null });
  assert.deepEqual(errorCause("⚠️ Codex a renvoyé une erreur. Réessayez. Détail technique : spawn EACCES"),
    { cause: "Codex a renvoyé une erreur. Réessayez.", detail: "spawn EACCES" });
  assert.deepEqual(errorCause("⏸️ Kimi est en pause après 3 échecs consécutifs : nouvel essai possible dans 30 s."),
    { cause: "Kimi est en pause après 3 échecs consécutifs : nouvel essai possible dans 30 s.", detail: null });
  assert.deepEqual(errorCause(""), { cause: "La réponse n’a pas abouti.", detail: null });
});

test("failedReply : échec d'une IA ou pause ; ni un arrêt demandé, ni le compte rendu du moteur ou de l'agent", () => {
  assert.equal(failedReply(msg({ status: "error" })), true);
  assert.equal(failedReply(msg({ status: "cooldown" })), true);
  assert.equal(failedReply(msg({ status: "done" })), false);
  assert.equal(failedReply(msg({ status: "error", meta: { user_aborted: true } })), false);
  assert.equal(failedReply(msg({ status: "error", meta: { provider_interrupted: true } })), false);
  // Le moteur Projet finit aussi un arrêt en `error`, avec son journal : ce n'est pas une IA à relancer.
  assert.equal(failedReply(msg({ status: "error", author_id: "engine" })), false);
  assert.equal(failedReply(msg({ status: "error", author_id: "agent" })), false);
});

test("pauseAlert : la raison de la pause en clair, jamais le code brut", () => {
  assert.equal(pauseAlert("Claude", "rate-limit"), "Claude est en pause : limite de demandes atteinte.");
  assert.equal(pauseAlert("Claude", "login-wall"), "Claude est en pause : reconnexion nécessaire.");
  assert.equal(pauseAlert("Claude", "inédite"), "Claude est en pause : raison inconnue.");
});

test("councilNote : la lecture du 1er tour en langage clair, sans pastille ni « council »", () => {
  assert.equal(councilNote("🟢 Consensus du council — Consensus UNANIME (3/3) : pour"), "Les 3 IA sont d’accord.");
  assert.equal(councilNote("🟢 Consensus du council — Consensus UNANIME (2/2) : autre"), "Les 2 IA ont répondu, sans position nette.");
  assert.equal(councilNote("🟡 Consensus du council — Consensus MAJORITAIRE (2/3) : contre. Dissensus : gemini"), "Un point les divise : 2 IA sur 3 sont d’accord.");
  assert.equal(councilNote("🟡 Consensus du council — Consensus MAJORITAIRE (2/3) : autre. Dissensus : kimi"), "Les IA ont répondu, sans position nette.");
  assert.equal(councilNote("🔴 Consensus du council — Pas de consensus (3 opinions individuelles) : pour(1), contre(1), mitige(1)"), "Les IA ne sont pas d’accord.");
  assert.equal(councilNote("🟢 Consensus du council — Consensus UNANIME (1/1) : pour"), "Une seule IA a répondu au 1er tour.");
  assert.equal(councilNote("🔴 Consensus du council — aucune opinion"), "Aucune IA n’a répondu au 1er tour.");
  // Forme inconnue : le texte du serveur, sans pictogramme ni jargon ajouté.
  assert.equal(councilNote("🟣 Autre chose"), "Autre chose");
});

test("councilRound : les tours dits simplement", () => {
  assert.equal(councilRound(1), "1er tour — chacun répond");
  assert.equal(councilRound(2), "2e tour — chacun relit les autres");
  assert.equal(councilRound(3), "Synthèse");
  assert.equal(councilRound(100), "Résultat de l’action");
  assert.equal(councilRound(4), "4e tour");
});
