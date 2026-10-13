// Spec 007 — politique pure du garde-fou gradué : échelle, déclencheurs,
// exemptions, signature d'appel, registre des coûts. Aucune I/O, horloge injectée.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  GUARD_LEVELS,
  RunGuard,
  RunCostLedger,
  STEER_MESSAGE_MAX_CHARS,
  jobCostCap,
  missionCostLevel,
  toolSignature,
  type BeatInput,
  type GuardThresholds,
} from "./run_guard.ts";

const T: GuardThresholds = {
  enabled: true,
  hard_stop: false,
  repeated_calls: 3,
  error_streak: 4,
  no_progress_beats: 2,
  token_velocity_per_min: 0,
  run_cost_soft_ratio: 0.75,
  daily_budget_soft_ratio: 0.8,
  grace_iterations: 2,
};

// iteration 0 : sous la grâce, no_progress et vélocité sont neutres — les tests
// ciblés sur un déclencheur ne voient que lui ; ceux des horloges fixent l'itération.
const quiet: BeatInput = {
  iteration: 0,
  costUsd: 0,
  maxCostUsd: 2,
  dailyCostUsd: 0,
  dailyBudgetUsd: 5,
  estimatedTurnUsd: 0,
  topSpender: true,
  nowMs: 1_000_000,
};

function beatAt(g: RunGuard, over: Partial<BeatInput> = {}, t: GuardThresholds = T) {
  return g.beat({ ...quiet, ...over }, t);
}

test("échelle : un seul cran par battement même avec trois déclencheurs actifs", () => {
  const g = new RunGuard();
  const t = { ...T, repeated_calls: 2, error_streak: 2 };
  g.recordTool("tavily.search", { q: "x" }, false);
  g.recordTool("tavily.search", { q: "x" }, false);
  // repeated_calls (2 identiques) + error_streak (2) + run_cost (1,6 ≥ 0,75 × 2).
  const d1 = beatAt(g, { costUsd: 1.6 }, t);
  assert.deepEqual(d1.triggers, ["repeated_calls", "error_streak", "run_cost"]);
  assert.equal(d1.from, "healthy");
  assert.equal(d1.level, "steering", "trois déclencheurs → un seul cran");
  assert.equal(d1.escalated, true);
  assert.ok(d1.steerMessage?.startsWith("[Garde-fou boby — pilotage] Signal : "));
  const d2 = beatAt(g, { costUsd: 1.6 }, t);
  assert.equal(d2.level, "constrained");
  assert.ok(d2.steerMessage?.startsWith("[Garde-fou boby — palier constrained]"));
  const d3 = beatAt(g, { costUsd: 1.6 }, t);
  assert.equal(d3.level, "constrained", "plafond constrained sans hard_stop");
  assert.equal(d3.changed, false);
  assert.equal(d3.escalated, false);
  assert.equal(d3.steerMessage, null, "l'action n'est émise qu'à l'escalade");
  assert.equal(d3.stop, false);
});

test("échelle : descente d'un cran par battement sain, motif « récupération » puis vide", () => {
  const g = new RunGuard();
  const t = { ...T, repeated_calls: 2 };
  g.recordTool("fs.read", { p: "a" }, true);
  g.recordTool("fs.read", { p: "a" }, true);
  assert.equal(beatAt(g, {}, t).level, "steering");
  assert.equal(beatAt(g, {}, t).level, "constrained");
  g.recordTool("fs.read", { p: "b" }, true); // appel différent : la série s'arrête
  const down1 = beatAt(g, {}, t);
  assert.equal(down1.level, "steering");
  assert.equal(down1.changed, true);
  assert.equal(down1.escalated, false);
  assert.match(down1.reason ?? "", /récupération/);
  assert.equal(down1.steerMessage, null);
  const down2 = beatAt(g, {}, t);
  assert.equal(down2.level, "healthy");
  assert.equal(down2.reason, null);
  assert.equal(g.level, "healthy");
});

test("hard_stop : plafond stopped atteint un cran après constrained, stop=true", () => {
  const g = new RunGuard();
  const t = { ...T, hard_stop: true, error_streak: 1 };
  g.recordTool("x.y", {}, false);
  assert.equal(beatAt(g, {}, t).level, "steering");
  assert.equal(beatAt(g, {}, t).level, "constrained");
  const d = beatAt(g, {}, t);
  assert.equal(d.level, "stopped");
  assert.equal(d.stop, true);
  assert.equal(d.steerMessage, null);
  assert.match(d.reason ?? "", /erreurs d'outil consécutives \(1\)/);
  assert.deepEqual(GUARD_LEVELS, ["healthy", "steering", "constrained", "stopped"]);
});

test("grâce : les 2 premières itérations exemptent no_progress et vélocité, jamais repeated_calls, error_streak ni les caps $", () => {
  const g = new RunGuard();
  const t = { ...T, token_velocity_per_min: 100 };
  g.recordTurn("", 4_000, 0);
  g.recordTurn("", 4_000, 1_000);
  g.recordTurn("", 4_000, 2_000); // 3 000 tokens en 2 s = bien au-dessus de 100/min
  // Trois battements sans progrès pendant la grâce : rien.
  assert.deepEqual(beatAt(g, { iteration: 0 }, t).triggers, []);
  assert.deepEqual(beatAt(g, { iteration: 1 }, t).triggers, []);
  assert.equal(g.level, "healthy");
  // Hors grâce : no_progress (3 battements sans progrès) et vélocité se déclenchent.
  const d = beatAt(g, { iteration: 2 }, t);
  assert.deepEqual(d.triggers, ["token_velocity", "no_progress"]);
  // Les caps $ et les séries ne sont pas exemptés pendant la grâce.
  const g2 = new RunGuard();
  g2.recordTool("a.b", {}, false);
  g2.recordTool("a.b", {}, false);
  g2.recordTool("a.b", {}, false);
  g2.recordTool("a.b", {}, false);
  const early = beatAt(g2, { iteration: 0, costUsd: 1.5 });
  assert.deepEqual(early.triggers, ["repeated_calls", "error_streak", "run_cost"]);
});

test("exempt(\"compaction\", 2) neutralise vélocité et no_progress pendant deux battements, pas repeated_calls", () => {
  const g = new RunGuard();
  const t = { ...T, token_velocity_per_min: 100, grace_iterations: 0 };
  g.recordTurn("", 8_000, 0);
  g.recordTurn("", 8_000, 1_000);
  g.recordTool("a.b", {}, true);
  g.recordTool("a.b", {}, true);
  g.recordTool("a.b", {}, true);
  beatAt(g, {}, t); // le battement précédent voit la signature nouvelle : progrès
  g.exempt("compaction", 2);
  const d1 = beatAt(g, {}, t);
  assert.deepEqual(d1.triggers, ["repeated_calls"], "1er battement exempté : seul repeated_calls");
  const d2 = beatAt(g, {}, t);
  assert.deepEqual(d2.triggers, ["repeated_calls"], "2e battement exempté");
  const d3 = beatAt(g, {}, t);
  assert.deepEqual(d3.triggers, ["repeated_calls", "token_velocity", "no_progress"], "exemption épuisée");
});

test("signature : args identiques à clés dans un autre ordre = même signature ; valeurs tronquées à 4 096 car.", () => {
  const a = toolSignature("fs.read", { path: "/x", opts: { depth: 2, hidden: true } });
  const b = toolSignature("fs.read", { opts: { hidden: true, depth: 2 }, path: "/x" });
  assert.equal(a, b);
  assert.notEqual(a, toolSignature("fs.read", { path: "/y", opts: { depth: 2, hidden: true } }));
  assert.notEqual(a, toolSignature("fs.write", { path: "/x", opts: { depth: 2, hidden: true } }));
  assert.match(a, /^[0-9a-f]{64}$/, "sha256 hex, jamais les args en clair");
  const long1 = toolSignature("t", { s: "a".repeat(5_000) + "FIN-1" });
  const long2 = toolSignature("t", { s: "a".repeat(5_000) + "FIN-2" });
  assert.equal(long1, long2, "au-delà de 4 096 caractères la queue est ignorée");
  // Le compteur de répétition suit la signature canonique.
  const g = new RunGuard();
  g.recordTool("fs.read", { path: "/x", opts: { depth: 2, hidden: true } }, true);
  g.recordTool("fs.read", { opts: { hidden: true, depth: 2 }, path: "/x" }, true);
  g.recordTool("fs.read", { path: "/x", opts: { hidden: true, depth: 2 } }, true);
  assert.equal(beatAt(g).level, "steering");
});

test("reason : jamais de valeur d'argument, seulement l'identifiant d'outil et des compteurs", () => {
  const g = new RunGuard();
  const secret = { path: "/Users/bibi/.ssh/id_ed25519", token: "VALEUR-SECRETE-42" };
  g.recordTool("filesystem.read_file", secret, true);
  g.recordTool("filesystem.read_file", secret, true);
  g.recordTool("filesystem.read_file", secret, true);
  const d = beatAt(g);
  assert.equal(d.level, "steering");
  assert.doesNotMatch(d.reason ?? "", /ssh|id_ed25519|SECRETE|42/);
  assert.doesNotMatch(d.steerMessage ?? "", /ssh|id_ed25519|SECRETE/);
  assert.match(d.reason ?? "", /appels d'outil identiques répétés \(3× filesystem\.read_file\)/);
  assert.ok((d.steerMessage ?? "").length <= STEER_MESSAGE_MAX_CHARS);
});

test("message de pilotage : gabarit statique borné à 600 caractères même avec un motif long", () => {
  const g = new RunGuard();
  const t = { ...T, repeated_calls: 1, error_streak: 1, no_progress_beats: 1, grace_iterations: 0, token_velocity_per_min: 1 };
  g.recordTurn("", 400_000, 0);
  g.recordTurn("", 400_000, 1);
  g.recordTool("un.outil.au.nom.particulierement.long.pour.deborder.le.motif.du.garde.fou", {}, false);
  beatAt(g, {}, t);
  const d = beatAt(g, { costUsd: 2, dailyCostUsd: 4.9 }, t);
  assert.ok(d.steerMessage !== null);
  assert.ok(d.steerMessage!.length <= STEER_MESSAGE_MAX_CHARS, `longueur ${d.steerMessage!.length}`);
  assert.ok((d.reason ?? "").length <= 200);
});

test("run_cost : 75 % du plafond déclenche, 100 % reste l'affaire de cost_exceeded ; cap 0 = désactivé", () => {
  const g = new RunGuard();
  assert.deepEqual(beatAt(g, { costUsd: 1.49, maxCostUsd: 2 }).triggers, []);
  assert.deepEqual(beatAt(g, { costUsd: 1.5, maxCostUsd: 2 }).triggers, ["run_cost"]);
  assert.match(beatAt(g, { costUsd: 1.5, maxCostUsd: 2 }).reason ?? "", /75 % du plafond \$ du run/);
  assert.deepEqual(beatAt(g, { costUsd: 50, maxCostUsd: 0 }).triggers, []);
});

test("daily_budget : 80 % du budget quotidien (dépense + tour estimé) ne blâme que le run le plus dépensier", () => {
  const g = new RunGuard();
  assert.deepEqual(beatAt(g, { dailyCostUsd: 3.8, dailyBudgetUsd: 5, estimatedTurnUsd: 0.1 }).triggers, []);
  assert.deepEqual(beatAt(g, { dailyCostUsd: 3.95, dailyBudgetUsd: 5, estimatedTurnUsd: 0.1 }).triggers, ["daily_budget"]);
  assert.match(beatAt(g, { dailyCostUsd: 3.95, dailyBudgetUsd: 5, estimatedTurnUsd: 0.1 }).reason ?? "", /80 % du budget quotidien/);
  assert.deepEqual(beatAt(g, { dailyCostUsd: 4.5, dailyBudgetUsd: 5, topSpender: false }).triggers, []);
  assert.deepEqual(beatAt(g, { dailyCostUsd: 4.5, dailyBudgetUsd: 0 }).triggers, [], "budget 0 = cap désactivé");
});

test("token_velocity : 0 désactive ; sinon Σ tokens estimés des 3 derniers tours ÷ minutes", () => {
  const g = new RunGuard();
  const t = { ...T, grace_iterations: 0, no_progress_beats: 50 };
  g.recordTurn("", 40_000, 0); // 10 000 tokens
  g.recordTurn("", 40_000, 30_000); // +10 000 en 30 s → 40 000/min
  assert.deepEqual(beatAt(g, {}, t).triggers, [], "seuil 0 : désactivé");
  const d = beatAt(g, {}, { ...t, token_velocity_per_min: 30_000 });
  assert.deepEqual(d.triggers, ["token_velocity"]);
  assert.match(d.reason ?? "", /40000 tokens\/min/);
  assert.deepEqual(beatAt(g, {}, { ...t, token_velocity_per_min: 60_000 }).triggers, []);
  // Un seul échantillon ou aucune durée écoulée : pas de vélocité calculable.
  const g2 = new RunGuard();
  g2.recordTurn("", 40_000, 5);
  assert.deepEqual(beatAt(g2, {}, { ...t, token_velocity_per_min: 1 }).triggers, []);
  g2.recordTurn("", 40_000, 5);
  assert.deepEqual(beatAt(g2, {}, { ...t, token_velocity_per_min: 1 }).triggers, []);
});

test("no_progress : trois horloges (signature inédite, écriture réussie, texte assistant) remettent le compteur à zéro", () => {
  const t = { ...T, grace_iterations: 0, repeated_calls: 50 };
  // (a) signature inédite
  const ga = new RunGuard();
  beatAt(ga, {}, t);
  assert.deepEqual(beatAt(ga, {}, t).triggers, ["no_progress"]);
  ga.recordTool("fs.read", { p: "nouveau" }, false);
  assert.deepEqual(beatAt(ga, {}, t).triggers, [], "une signature jamais vue est un progrès, même en échec");
  // (b) succès d'un outil d'écriture déjà vu
  const gb = new RunGuard({ progressTools: new Set(["filesystem.write_file"]) });
  gb.recordTool("filesystem.write_file", { p: "a" }, false);
  beatAt(gb, {}, t);
  beatAt(gb, {}, t);
  assert.deepEqual(beatAt(gb, {}, t).triggers, ["no_progress"]);
  gb.recordTool("filesystem.write_file", { p: "a" }, true);
  assert.deepEqual(beatAt(gb, {}, t).triggers, []);
  gb.recordTool("filesystem.write_file", { p: "a" }, false);
  beatAt(gb, {}, t);
  assert.deepEqual(beatAt(gb, {}, t).triggers, ["no_progress"], "un échec d'écriture déjà vu n'est pas un progrès");
  // (c) texte assistant non vide
  const gc = new RunGuard();
  beatAt(gc, {}, t);
  gc.recordTurn("   ", 3, 0);
  assert.deepEqual(beatAt(gc, {}, t).triggers, ["no_progress"], "un texte blanc ne compte pas");
  gc.recordTurn("Je résume ce que j'ai essayé.", 30, 1);
  assert.deepEqual(beatAt(gc, {}, t).triggers, []);
});

test("error_streak : tout outil compte, un succès intercalé remet à zéro", () => {
  const g = new RunGuard();
  g.recordTool("a", { i: 1 }, false);
  g.recordTool("b", { i: 2 }, false);
  g.recordTool("c", { i: 3 }, false);
  assert.deepEqual(beatAt(g).triggers, []);
  g.recordTool("d", { i: 4 }, false);
  const d = beatAt(g);
  assert.deepEqual(d.triggers, ["error_streak"]);
  assert.match(d.reason ?? "", /erreurs d'outil consécutives \(4\)/);
  g.recordTool("e", { i: 5 }, true);
  g.recordTool("f", { i: 6 }, false);
  assert.deepEqual(beatAt(g).triggers, []);
});

test("enabled=false : palier healthy, aucun message, aucun déclencheur rapporté", () => {
  const g = new RunGuard();
  g.recordTool("a", {}, false);
  g.recordTool("a", {}, false);
  g.recordTool("a", {}, false);
  assert.equal(beatAt(g).level, "steering");
  const off = beatAt(g, { costUsd: 2 }, { ...T, enabled: false });
  assert.equal(off.level, "healthy");
  assert.equal(off.changed, true);
  assert.deepEqual(off.triggers, []);
  assert.equal(off.steerMessage, null);
  assert.equal(off.reason, null);
});

test("beat : numéro de battement croissant et from/level cohérents", () => {
  const g = new RunGuard();
  assert.equal(beatAt(g).beat, 1);
  assert.equal(beatAt(g).beat, 2);
  const d = beatAt(g);
  assert.equal(d.from, "healthy");
  assert.equal(d.level, "healthy");
  assert.equal(d.changed, false);
});

test("registre des coûts : blâme du run actif le plus dépensier, oubli au terminal, Σ par mission", () => {
  const ledger = new RunCostLedger();
  ledger.note("r1", 0.4, "m1");
  ledger.note("r2", 0.1, "m1");
  ledger.note("r3", 0.9);
  assert.equal(ledger.isTopSpender("r3"), true);
  assert.equal(ledger.isTopSpender("r1"), false);
  assert.equal(ledger.isTopSpender("inconnu"), false);
  ledger.forgetRun("r3");
  assert.equal(ledger.isTopSpender("r1"), true, "après le terminal de r3, r1 devient le plus dépensier");
  assert.equal(ledger.isTopSpender("r3"), false, "un run oublié n'est plus blâmable");
  assert.equal(ledger.missionSpendUsd("m1"), 0.5);
  ledger.note("r4", 0.25, "m1");
  ledger.forgetRun("r1");
  assert.equal(ledger.missionSpendUsd("m1"), 0.75, "la dépense de mission survit à l'oubli des runs");
  assert.equal(ledger.missionSpendUsd("m-absente"), 0);
  ledger.forgetMission("m1");
  assert.equal(ledger.missionSpendUsd("m1"), 0);
  // Égalité à zéro : personne n'a dépensé, chacun est « le plus dépensier ».
  const empty = new RunCostLedger();
  empty.note("a", 0);
  empty.note("b", 0);
  assert.equal(empty.isTopSpender("a"), true);
  assert.equal(empty.isTopSpender("b"), true);
  // Deltas invalides ignorés.
  empty.note("a", Number.NaN);
  empty.note("a", -1);
  assert.equal(empty.isTopSpender("b"), true);
});

test("jobCostCap : (RUNNING déjà vus + 1) × estimation ; cap 0 = désactivé", () => {
  assert.deepEqual(jobCostCap(0, 0.05, 0.5), { projectedUsd: 0.05, exceeded: false });
  assert.deepEqual(jobCostCap(1, 0.05, 0.08), { projectedUsd: 0.1, exceeded: true });
  assert.deepEqual(jobCostCap(1, 0.05, 0.1), { projectedUsd: 0.1, exceeded: false }, "égalité = pas de dépassement");
  assert.deepEqual(jobCostCap(9, 0.1, 0), { projectedUsd: 1, exceeded: false }, "cap 0 : désactivé");
  assert.deepEqual(jobCostCap(-3, -1, 1), { projectedUsd: 0, exceeded: false }, "entrées négatives neutralisées");
});

test("missionCostLevel : cap 0 = healthy ; ≥ 75 % steering ; ≥ 100 % stopped", () => {
  assert.equal(missionCostLevel(100, 0, 0.75), "healthy");
  assert.equal(missionCostLevel(4.49, 6, 0.75), "healthy");
  assert.equal(missionCostLevel(4.5, 6, 0.75), "steering");
  assert.equal(missionCostLevel(5.99, 6, 0.75), "steering");
  assert.equal(missionCostLevel(6, 6, 0.75), "stopped");
});
