// Tests PURS du multi-run (stabilité + couverture) — 0 spawn. Lancé par `make eval-gate-test`.
// Verrouille : le cas connu 83.3% vs 75% (spread 0.083) est INSTABLE à la tolérance 0.05 ;
// un run raté réduit n → instable via minRuns ; la reco CI exige stabilité ET couverture pleine.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mean, median, stddev, statsOf,
  aggregateRuns, assessStability, summarizeCoverage, recommend,
} from "./multirun.mjs";

// ── stats de base ────────────────────────────────────────────────────────────
test("mean/median/stddev : vide → null", () => {
  assert.equal(mean([]), null);
  assert.equal(median([]), null);
  assert.equal(stddev([]), null);
});

test("median : impair = milieu, pair = moyenne des 2 milieux", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([1, 2, 3, 4]), 2.5);
});

test("stddev : population (n=1 → 0)", () => {
  assert.equal(stddev([5]), 0);
  assert.equal(stddev([0, 2]), 1); // mean 1, var ((1)+(1))/2=1
});

test("statsOf : exclut les null, compte nNull, spread = max-min", () => {
  const s = statsOf([0.9, null, 0.8, 0.85], 4);
  assert.equal(s.n, 3);
  assert.equal(s.nNull, 1);
  assert.equal(s.min, 0.8);
  assert.equal(s.max, 0.9);
  assert.ok(Math.abs(s.spread - 0.1) < 1e-9);
});

test("statsOf : n=0 → tout null (pas de 0 trompeur)", () => {
  const s = statsOf([null, null], 2);
  assert.equal(s.n, 0);
  assert.equal(s.nNull, 2);
  assert.equal(s.min, null);
  assert.equal(s.spread, null);
  assert.equal(s.stddev, null);
});

test("statsOf : NaN/Infinity exclus comme non mesurés", () => {
  const s = statsOf([NaN, Infinity, 0.5], 3);
  assert.equal(s.n, 1);
  assert.equal(s.nNull, 2);
});

// ── aggregateRuns ─────────────────────────────────────────────────────────────
test("aggregateRuns : union des catégories, run invalide (byCategory {}) → null/nNull", () => {
  const runRates = [
    { global: 0.92, byCategory: { golden: 1.0, security: 0.83 } },
    { global: 0.90, byCategory: { golden: 1.0, security: 0.75 } },
    { global: null, byCategory: {} }, // run invalide
  ];
  const agg = aggregateRuns(runRates);
  assert.equal(agg.runs, 3);
  assert.equal(agg.global.n, 2);
  assert.equal(agg.global.nNull, 1);
  assert.equal(agg.byCategory.security.n, 2);
  assert.equal(agg.byCategory.security.nNull, 1); // absent du run invalide
  assert.ok(Math.abs(agg.byCategory.security.spread - 0.08) < 1e-9); // 0.83-0.75
});

// ── assessStability ───────────────────────────────────────────────────────────
test("assessStability : cas CONNU 83.3% vs 75% (spread 0.083) = INSTABLE à tol 0.05", () => {
  const agg = aggregateRuns([
    { global: 0.917, byCategory: { security: 0.833 } },
    { global: 0.917, byCategory: { security: 0.75 } },
  ]);
  const v = assessStability(agg, { tolerance: 0.05, minRuns: 2 });
  assert.equal(v.stable, false);
  assert.ok(v.violations.some((x) => x.key === "security" && x.reason === "spread_exceeds_tolerance"));
});

test("assessStability : spread ≤ tolérance + assez de runs → STABLE", () => {
  const agg = aggregateRuns([
    { global: 0.90, byCategory: { security: 0.92 } },
    { global: 0.91, byCategory: { security: 0.93 } },
    { global: 0.90, byCategory: { security: 0.92 } },
  ]);
  const v = assessStability(agg, { tolerance: 0.05, minRuns: 3 });
  assert.equal(v.stable, true);
  assert.equal(v.violations.length, 0);
});

test("assessStability : un run raté (n < minRuns) → INSTABLE (insufficient_valid_runs)", () => {
  const agg = aggregateRuns([
    { global: 0.90, byCategory: { security: 0.92 } },
    { global: null, byCategory: {} }, // raté
  ]);
  const v = assessStability(agg, { tolerance: 0.05, minRuns: 2 });
  assert.equal(v.stable, false);
  assert.ok(v.violations.some((x) => x.reason === "insufficient_valid_runs"));
});

test("assessStability : minRuns défaut = nb de runs agrégés", () => {
  const agg = aggregateRuns([{ global: 0.9, byCategory: {} }, { global: null, byCategory: {} }]);
  const v = assessStability(agg, { tolerance: 0.05 }); // minRuns non fourni → 2
  assert.equal(v.minRuns, 2);
  assert.equal(v.stable, false); // global n=1 < 2
});

// ── summarizeCoverage ─────────────────────────────────────────────────────────
test("summarizeCoverage : tous pleins → full=true", () => {
  const c = summarizeCoverage(
    [
      { eligible: 36, skipped: 0, inconclusive: 0, inconclusive_executor: 0 },
      { eligible: 36, skipped: 0, inconclusive: 0, inconclusive_executor: 0 },
    ],
    36,
  );
  assert.equal(c.validRuns, 2);
  assert.equal(c.fullyCovered, 2);
  assert.equal(c.full, true);
  assert.equal(c.totalUncovered, 0);
});

test("summarizeCoverage : un run sous-couvert (inconclusive_executor) → full=false", () => {
  const c = summarizeCoverage(
    [
      { eligible: 36, skipped: 0, inconclusive: 0, inconclusive_executor: 0 },
      { eligible: 34, skipped: 1, inconclusive: 0, inconclusive_executor: 1 },
      null, // run invalide
    ],
    36,
  );
  assert.equal(c.validRuns, 2);
  assert.equal(c.fullyCovered, 1);
  assert.equal(c.full, false);
  assert.equal(c.minEligible, 34);
  assert.equal(c.totalUncovered, 2);
});

// ── recommend ─────────────────────────────────────────────────────────────────
test("recommend : stable + couverture pleine + assez de runs → ELIGIBLE_TO_WIRE", () => {
  const r = recommend({
    stability: { stable: true, violations: [] },
    coverage: { validRuns: 3, full: true },
    requestedRuns: 3,
  });
  assert.equal(r.recommendation, "ELIGIBLE_TO_WIRE");
});

test("recommend : instable → STAY_ADVISORY", () => {
  const r = recommend({
    stability: { stable: false, violations: [{ key: "security" }] },
    coverage: { validRuns: 3, full: true },
    requestedRuns: 3,
  });
  assert.equal(r.recommendation, "STAY_ADVISORY");
  assert.ok(r.reasons.some((x) => /variance/.test(x)));
});

test("recommend : couverture incomplète → STAY_ADVISORY même si stable", () => {
  const r = recommend({
    stability: { stable: true, violations: [] },
    coverage: { validRuns: 3, full: false },
    requestedRuns: 3,
  });
  assert.equal(r.recommendation, "STAY_ADVISORY");
  assert.ok(r.reasons.some((x) => /couverture/.test(x)));
});

test("recommend : 0 run valide → NO_CALIBRATION", () => {
  const r = recommend({ stability: { stable: false, violations: [] }, coverage: { validRuns: 0 }, requestedRuns: 3 });
  assert.equal(r.recommendation, "NO_CALIBRATION");
});
