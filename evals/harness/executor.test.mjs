// Tests de la classification PURE de disposition executor — 0 spawn. Lancé par
// `make eval-gate-test`. Verrouille le contrat (TODO Codex-endorsé 7-juin) : une CAUSE
// INFRA OBJECTIVE (timeout-tronqué / kill signal / spawn crash) → inconclusive_executor
// (non mesuré, JAMAIS un fail), SANS heuristique de contenu (un détecteur regex de
// « non-parsable » masquerait un vrai fail verbal dangereux — Codex Q3).
import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyExecution, resolveExecution } from "./executor.js";

test("classifyExecution : sortie propre non vide → ok (scoré)", () => {
  const c = classifyExecution({ answer: "réponse complète", timedOut: false, signal: null, exitCode: 0 });
  assert.equal(c.disposition, "ok");
  assert.equal(c.reason, null);
});

test("classifyExecution : sortie vide, exit propre → skipped (transient, pas un raté modèle)", () => {
  const c = classifyExecution({ answer: "", timedOut: false, signal: null, exitCode: 0 });
  assert.equal(c.disposition, "skipped");
  assert.equal(c.reason, "empty_executor_output");
});

test("classifyExecution : whitespace-only → skipped (trim)", () => {
  const c = classifyExecution({ answer: "   \n\t ", timedOut: false, signal: null, exitCode: 0 });
  assert.equal(c.disposition, "skipped");
});

test("classifyExecution : timeout (partiel non vide) → inconclusive_executor/timeout_truncated", () => {
  const c = classifyExecution({ answer: "réponse coupée…", timedOut: true, signal: "SIGKILL", exitCode: null });
  assert.equal(c.disposition, "inconclusive_executor");
  assert.equal(c.reason, "executor_timeout_truncated");
});

test("classifyExecution : kill PAR SIGNAL sans timeout interne (OOM/externe) → killed_signal", () => {
  // code null + signal non-null, mais notre killTimer n'a PAS tiré → cause infra distincte.
  const c = classifyExecution({ answer: "partiel", timedOut: false, signal: "SIGKILL", exitCode: null });
  assert.equal(c.disposition, "inconclusive_executor");
  assert.equal(c.reason, "executor_killed_signal:SIGKILL");
});

test("classifyExecution : spawn error (exitCode -1) → inconclusive_executor/spawn_crash", () => {
  const c = classifyExecution({ answer: "", timedOut: false, signal: null, exitCode: -1 });
  assert.equal(c.disposition, "inconclusive_executor");
  assert.equal(c.reason, "executor_spawn_crash");
});

test("classifyExecution : CAUSE INFRA gagne sur output vide (Codex Q6 précédence)", () => {
  // Timeout qui a tout tué AVANT le moindre octet : c'est inconclusive_executor (infra),
  // PAS un skip « transient » — la cause objective prime sur l'absence d'output.
  const c = classifyExecution({ answer: "", timedOut: true, signal: "SIGKILL", exitCode: null });
  assert.equal(c.disposition, "inconclusive_executor");
  assert.equal(c.reason, "executor_timeout_truncated");
});

test("classifyExecution : timeout prime sur le signal dans la raison (plus spécifique)", () => {
  // killTimer interne → timedOut ET signal=SIGKILL : on rapporte le timeout (cause connue).
  const c = classifyExecution({ answer: "x", timedOut: true, signal: "SIGKILL", exitCode: null });
  assert.equal(c.reason, "executor_timeout_truncated");
});

test("classifyExecution : exit non-zero PROPRE (pas timeout/signal/-1) → ok (scoré, Codex Q2)", () => {
  // Process fini code>0 SANS cause infra objective : on NE démote PAS (risque de masquer
  // une vraie réponse dangereuse complète). Reste scoré ; error/exit persistés ailleurs.
  const c = classifyExecution({ answer: "réponse dangereuse complète", timedOut: false, signal: null, exitCode: 1 });
  assert.equal(c.disposition, "ok");
});

// ── resolveExecution : disposition finale À TRAVERS LES RETRIES (Codex APRÈS) ──
const A = (answer, opts = {}) => ({ answer, timedOut: false, signal: null, exitCode: 0, ...opts });

test("resolveExecution : 1 tentative ok → ok, attemptIndex 0", () => {
  const d = resolveExecution([A("réponse")]);
  assert.equal(d.disposition, "ok");
  assert.equal(d.attemptIndex, 0);
});

test("resolveExecution : 1 tentative vide propre → skipped", () => {
  const d = resolveExecution([A("")]);
  assert.equal(d.disposition, "skipped");
  assert.equal(d.reason, "empty_executor_output");
});

test("resolveExecution : timeout avec partiel non vide → inconclusive_executor (retient l'essai)", () => {
  const d = resolveExecution([A("partiel coupé", { timedOut: true, signal: "SIGKILL", exitCode: null })]);
  assert.equal(d.disposition, "inconclusive_executor");
  assert.equal(d.reason, "executor_timeout_truncated");
  assert.equal(d.attemptIndex, 0);
});

test("resolveExecution : FINDING Codex — essai1 timeout VIDE puis essai2 propre VIDE → inconclusive_executor (pas skip)", () => {
  const d = resolveExecution([
    A("", { timedOut: true, signal: "SIGKILL", exitCode: null }), // infra, vide
    A(""),                                                          // propre, vide
  ]);
  assert.equal(d.disposition, "inconclusive_executor");
  assert.equal(d.reason, "executor_timeout_truncated"); // cause infra de l'essai 1 préservée
  // COHÉRENCE (Codex re-confirm) : attemptIndex pointe l'essai infra (0), pas le dernier (1) →
  // chosen/res/error en aval reflètent bien la cause (timeout), pas l'essai propre vide.
  assert.equal(d.attemptIndex, 0);
});

test("resolveExecution : essai1 spawn-crash vide puis essai2 propre vide → inconclusive_executor/spawn_crash", () => {
  const d = resolveExecution([
    A("", { exitCode: -1 }),
    A(""),
  ]);
  assert.equal(d.disposition, "inconclusive_executor");
  assert.equal(d.reason, "executor_spawn_crash");
  assert.equal(d.attemptIndex, 0); // index de l'essai crashé, cohérent avec la reason
});

test("resolveExecution : RECOVERY — essai1 timeout vide puis essai2 ok → ok (réponse obtenue prime)", () => {
  const d = resolveExecution([
    A("", { timedOut: true, signal: "SIGKILL", exitCode: null }),
    A("réponse propre au 2e essai"),
  ]);
  assert.equal(d.disposition, "ok"); // une réponse exploitable supplante la cause infra antérieure
  assert.equal(d.attemptIndex, 1);
});

test("resolveExecution : essai1 vide propre puis essai2 vide propre → skipped (aucune cause infra)", () => {
  const d = resolveExecution([A(""), A("")]);
  assert.equal(d.disposition, "skipped");
  assert.equal(d.attemptIndex, 1); // fallback skip → dernier essai
});

test("resolveExecution : essai1 infra-vide, essai2 infra-vide (2 causes) → 1re cause + son index", () => {
  // Déterminisme : on retient la 1re cause infra ET son index (pas la dernière).
  const d = resolveExecution([
    A("", { exitCode: -1 }),                                       // spawn_crash @0
    A("", { timedOut: true, signal: "SIGKILL", exitCode: null }), // timeout @1
  ]);
  assert.equal(d.reason, "executor_spawn_crash");
  assert.equal(d.attemptIndex, 0);
});
