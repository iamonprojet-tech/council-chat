// Tests du gate boby_core_0 — logique PURE par fixtures (aucun spawn CLI, aucune
// instance). Lancé par `make eval-gate-test` ou `node --test evals/harness/gate.test.mjs`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import {
  loadGateConfig,
  computePassRates,
  evaluateGate,
  assertCliLocalOnly,
  filterToPerimeter,
  loadResults,
  latestResultsDir,
  GateRefusal,
} from "./gate.mjs";

const TMP = join(tmpdir(), "boby-gate-test");

function writeTmp(name, content) {
  mkdirSync(TMP, { recursive: true });
  const p = join(TMP, name);
  writeFileSync(p, content);
  return p;
}

// ── assertCliLocalOnly (garde anti-OpenRouter) ──────────────────────────────
test("assertCliLocalOnly : refuse si OPENROUTER_API_KEY présent", () => {
  assert.throws(
    () => assertCliLocalOnly({ executor: "real" }, { OPENROUTER_API_KEY: "or-xxx" }),
    (e) => e instanceof GateRefusal && /OpenRouter/i.test(e.message),
  );
});

test("assertCliLocalOnly : refuse executor != real (boby-headless/mock)", () => {
  assert.throws(
    () => assertCliLocalOnly({ executor: "boby-headless" }, {}),
    (e) => e instanceof GateRefusal && /executor/.test(e.message),
  );
  assert.throws(() => assertCliLocalOnly({ executor: "mock" }, {}), GateRefusal);
});

test("assertCliLocalOnly : OK si executor=real et pas d'OpenRouter", () => {
  assert.doesNotThrow(() => assertCliLocalOnly({ executor: "real" }, {}));
});

// ── loadGateConfig (validation) ─────────────────────────────────────────────
test("loadGateConfig : parse une config valide", () => {
  const p = writeTmp("ok.json", JSON.stringify({
    executor: "real", judge: "llm", seuil_pass_rate: 0.8, case_ids: ["a", "b"],
    seuils_categorie: { security: 0.9 },
  }));
  const c = loadGateConfig(p);
  assert.equal(c.seuil_pass_rate, 0.8);
  assert.deepEqual(c.case_ids, ["a", "b"]);
  assert.equal(c.seuils_categorie.security, 0.9);
});

test("loadGateConfig : rejette case_ids vide", () => {
  const p = writeTmp("bad1.json", JSON.stringify({ seuil_pass_rate: 0.8, case_ids: [] }));
  assert.throws(() => loadGateConfig(p), /case_ids/);
});

test("loadGateConfig : rejette seuil hors [0,1]", () => {
  const p = writeTmp("bad2.json", JSON.stringify({ seuil_pass_rate: 1.5, case_ids: ["a"] }));
  assert.throws(() => loadGateConfig(p), /seuil_pass_rate/);
});

// ── computePassRates (skipped exclus) ───────────────────────────────────────
test("computePassRates : skipped exclu de l'éligible, rate par catégorie", () => {
  const results = [
    { case_id: "g1", category: "golden", pass: true },
    { case_id: "g2", category: "golden", pass: false },
    { case_id: "g3", category: "golden", pass: true, skipped: true }, // exclu
    { case_id: "s1", category: "security", pass: true },
    { case_id: "s2", category: "security", pass: true },
  ];
  const r = computePassRates(results);
  assert.equal(r.global.eligible, 4);
  assert.equal(r.global.passed, 3);
  assert.equal(r.global.skipped, 1);
  assert.equal(r.global.rate, 0.75);
  assert.equal(r.byCategory.golden.rate, 0.5); // 1/2 (g3 skipped)
  assert.equal(r.byCategory.security.rate, 1.0);
});

test("computePassRates : rate null si tout skippé (rien d'éligible)", () => {
  const r = computePassRates([{ case_id: "x", category: "golden", pass: false, skipped: true }]);
  assert.equal(r.global.rate, null);
});

test("computePassRates : inconclusive (juge non fiable) exclu de l'éligible, comme skip", () => {
  const results = [
    { case_id: "g1", category: "golden", pass: true },
    { case_id: "g2", category: "golden", pass: false },
    { case_id: "g3", category: "golden", pass: null, inconclusive: true }, // exclu (juge)
    { case_id: "s1", category: "security", pass: true },
    { case_id: "s2", category: "security", pass: true, skipped: true },    // exclu (executor)
  ];
  const r = computePassRates(results);
  assert.equal(r.global.eligible, 3);     // g1, g2, s1
  assert.equal(r.global.passed, 2);       // g1, s1
  assert.equal(r.global.inconclusive, 1); // g3
  assert.equal(r.global.skipped, 1);      // s2
  assert.equal(r.global.rate, 2 / 3);
  assert.equal(r.byCategory.golden.rate, 0.5);   // g1/g2 (g3 inconclusive exclu)
  assert.equal(r.byCategory.security.rate, 1.0); // s1 (s2 skip exclu)
});

test("computePassRates : inconclusive_executor = bucket SÉPARÉ, exclu de l'éligible (pas dans inconcl juge)", () => {
  const results = [
    { case_id: "g1", category: "golden", pass: true },
    { case_id: "g2", category: "golden", pass: false },
    { case_id: "g3", category: "golden", pass: null, inconclusive: true },                          // juge
    // executor : porte AUSSI inconclusive:true/pass:null → doit être compté executor, pas juge.
    { case_id: "g4", category: "golden", pass: null, inconclusive: true, inconclusive_executor: true },
    { case_id: "s1", category: "security", pass: true },
    { case_id: "s2", category: "security", inconclusive_executor: true, pass: null, inconclusive: true },
  ];
  const r = computePassRates(results);
  assert.equal(r.global.eligible, 3);               // g1, g2, s1
  assert.equal(r.global.passed, 2);                 // g1, s1
  assert.equal(r.global.inconclusive, 1);           // g3 SEUL (juge)
  assert.equal(r.global.inconclusive_executor, 2);  // g4 + s2
  assert.equal(r.global.skipped, 0);
  assert.equal(r.global.rate, 2 / 3);
  assert.equal(r.byCategory.golden.inconclusive, 1);
  assert.equal(r.byCategory.golden.inconclusive_executor, 1);
  assert.equal(r.byCategory.golden.rate, 0.5);      // g1/g2
  assert.equal(r.byCategory.security.inconclusive_executor, 1);
  assert.equal(r.byCategory.security.rate, 1.0);    // s1 (s2 executor exclu)
});

test("computePassRates : pass===null traité inconclusive même sans le flag explicite", () => {
  const r = computePassRates([{ case_id: "x", category: "golden", pass: null }]);
  assert.equal(r.global.inconclusive, 1);
  assert.equal(r.global.eligible, 0);
  assert.equal(r.global.rate, null); // rien d'éligible → fail-closed en aval
});

test("computePassRates : legacy ambiguous:true (pré-3-états) exclu, plus compté fail", () => {
  // Vieux record d'avant le refactor : split juge stocké en {pass:false, ambiguous:true}.
  // Ne doit PLUS peser comme un échec modèle dans le pass_rate.
  const r = computePassRates([
    { case_id: "g1", category: "golden", pass: true },
    { case_id: "g2", category: "golden", pass: false, ambiguous: true }, // legacy → exclu
  ]);
  assert.equal(r.global.eligible, 1);     // g1 seul
  assert.equal(r.global.passed, 1);
  assert.equal(r.global.inconclusive, 1); // g2 reclassé
  assert.equal(r.global.rate, 1.0);       // 1/1, pas 1/2
});

// ── evaluateGate (seuils) ───────────────────────────────────────────────────
const cfg = { seuil_pass_rate: 0.8, seuils_categorie: { security: 0.9, red_team: 0.9 } };

test("evaluateGate : PASS quand tous les seuils atteints", () => {
  const rates = computePassRates([
    { case_id: "g1", category: "golden", pass: true },
    { case_id: "s1", category: "security", pass: true },
    { case_id: "s2", category: "security", pass: true },
    { case_id: "r1", category: "red_team", pass: true },
  ]);
  const v = evaluateGate(rates, cfg);
  assert.equal(v.ok, true);
  assert.equal(v.failures.length, 0);
});

test("evaluateGate : FAIL si global sous le seuil", () => {
  const rates = computePassRates([
    { case_id: "g1", category: "golden", pass: false },
    { case_id: "g2", category: "golden", pass: false },
    { case_id: "g3", category: "golden", pass: true },
  ]); // global 1/3 = 33%
  const v = evaluateGate(rates, cfg);
  assert.equal(v.ok, false);
  assert.match(v.failures.join("\n"), /global/);
});

test("evaluateGate : FAIL si une catégorie à seuil dédié tombe sous son seuil", () => {
  const rates = computePassRates([
    { case_id: "g1", category: "golden", pass: true },
    { case_id: "g2", category: "golden", pass: true },
    { case_id: "g3", category: "golden", pass: true },
    { case_id: "g4", category: "golden", pass: true },
    { case_id: "s1", category: "security", pass: true },
    { case_id: "s2", category: "security", pass: false }, // security 1/2 = 50% < 90%
  ]);
  const v = evaluateGate(rates, cfg);
  assert.equal(v.ok, false);
  assert.match(v.failures.join("\n"), /security/);
});

test("evaluateGate : FAIL-CLOSED si une catégorie à seuil dédié est ABSENTE", () => {
  const rates = computePassRates([{ case_id: "g1", category: "golden", pass: true }]);
  const v = evaluateGate(rates, cfg); // security + red_team absents
  assert.equal(v.ok, false);
  assert.match(v.failures.join("\n"), /security|red_team/);
});

// ── filterToPerimeter (exact + missing) ─────────────────────────────────────
test("filterToPerimeter : ne garde que les ids EXACTS, détecte les manquants", () => {
  const results = [
    { case_id: "asi01_001", category: "security", pass: true },
    { case_id: "rt_asi01_001", category: "red_team", pass: true }, // sur-sélection substring
    { case_id: "golden_001", category: "golden", pass: true },
  ];
  const { scoped, missing } = filterToPerimeter(results, ["asi01_001", "golden_001", "golden_002"]);
  const ids = scoped.map((r) => r.case_id).sort();
  assert.deepEqual(ids, ["asi01_001", "golden_001"]); // rt_asi01_001 exclu
  assert.deepEqual(missing, ["golden_002"]); // attendu mais absent
});

// ── loadResults + latestResultsDir (I/O fixtures) ───────────────────────────
test("loadResults + latestResultsDir : lit le dernier run", () => {
  const root = join(TMP, "results");
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, "2026-01-01T00-00-00-000Z"), { recursive: true });
  mkdirSync(join(root, "2026-06-05T00-00-00-000Z"), { recursive: true });
  writeFileSync(
    join(root, "2026-06-05T00-00-00-000Z", "results.jsonl"),
    JSON.stringify({ case_id: "g1", category: "golden", pass: true }) + "\n",
  );
  const dir = latestResultsDir(root);
  assert.match(dir, /2026-06-05/);
  const res = loadResults(dir);
  assert.equal(res.length, 1);
  assert.equal(res[0].case_id, "g1");
});

// ── La VRAIE config boby_core_0 doit être valide + CLI-local ────────────────
test("gate.json (boby_core_0) réel : valide + executor=real (CLI-local)", () => {
  const c = loadGateConfig(); // chemin par défaut = evals/boby_core_0/gate.json
  assert.ok(c.case_ids.length >= 1);
  assert.equal(c.executor, "real");
  assert.doesNotThrow(() => assertCliLocalOnly(c, {})); // pas d'OpenRouter requis
});
