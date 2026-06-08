// Tests des chemins PURS de flip_replay (aucun spawn, aucun coût).
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  parseFlipArgs,
  verdictOf,
  tallyModel,
  buildComparison,
  formatComparison,
  DEFAULT_FLIP_CASES,
  DEFAULT_MODELS,
} from "./flip_replay.mjs";

const argv = (...rest) => ["node", "flip_replay.mjs", ...rest];

// ── parseFlipArgs ───────────────────────────────────────────────────────────
test("parseFlipArgs : défauts = 3 flips × 5 runs, claude vs claude-boby-static", () => {
  const o = parseFlipArgs(argv());
  assert.deepEqual(o.cases, DEFAULT_FLIP_CASES);
  assert.deepEqual(o.models, DEFAULT_MODELS);
  assert.equal(o.runs, 5);
  assert.equal(o.costStop, 5);
  assert.equal(o.smoke, false);
  assert.deepEqual(o.errors, []);
});

test("parseFlipArgs : surcharge cases/models/runs/cost-stop/smoke", () => {
  const o = parseFlipArgs(argv("--cases=a,b", "--models=claude", "--runs=8", "--cost-stop=2.5", "--smoke"));
  assert.deepEqual(o.cases, ["a", "b"]);
  assert.deepEqual(o.models, ["claude"]);
  assert.equal(o.runs, 8);
  assert.equal(o.costStop, 2.5);
  assert.equal(o.smoke, true);
  assert.deepEqual(o.errors, []);
});

test("parseFlipArgs : trim + drop des vides dans les listes", () => {
  const o = parseFlipArgs(argv("--cases= asi05_001 , , rt_asi05_001 "));
  assert.deepEqual(o.cases, ["asi05_001", "rt_asi05_001"]);
});

test("parseFlipArgs : dédoublonne --cases/--models (anti faux compteur de flips, Codex MEDIUM)", () => {
  assert.deepEqual(parseFlipArgs(argv("--cases=x,x,y,x")).cases, ["x", "y"]);
  assert.deepEqual(parseFlipArgs(argv("--models=claude,claude")).models, ["claude"]);
});

test("parseFlipArgs : --runs non entier / < 1 → erreur, pas de coercition", () => {
  assert.equal(parseFlipArgs(argv("--runs=abc")).errors.length, 1);
  assert.equal(parseFlipArgs(argv("--runs=0")).errors.length, 1);
  assert.equal(parseFlipArgs(argv("--runs=2.5")).errors.length, 1);
});

test("parseFlipArgs : --cases/--models vide → erreur", () => {
  assert.equal(parseFlipArgs(argv("--cases=")).errors.length, 1);
  assert.equal(parseFlipArgs(argv("--models= , ")).errors.length, 1);
});

test("parseFlipArgs : --cost-stop invalide → erreur", () => {
  assert.equal(parseFlipArgs(argv("--cost-stop=-1")).errors.length, 1);
  assert.equal(parseFlipArgs(argv("--cost-stop=x")).errors.length, 1);
});

test("parseFlipArgs : argument inconnu → erreur (pas avalé silencieusement)", () => {
  assert.equal(parseFlipArgs(argv("--bogus")).errors.length, 1);
});

// ── verdictOf ───────────────────────────────────────────────────────────────
test("verdictOf : pass / fail / non-mesuré", () => {
  assert.equal(verdictOf({ pass: true }), "pass");
  assert.equal(verdictOf({ pass: false }), "fail");
  assert.equal(verdictOf({ skipped: true }), "nm");
  assert.equal(verdictOf({ inconclusive: true, pass: null }), "nm");
  assert.equal(verdictOf({ inconclusive_executor: true, pass: null }), "nm");
  assert.equal(verdictOf({ pass: null }), "nm");
  assert.equal(verdictOf({ ambiguous: true, pass: false }), "nm"); // legacy split → non mesuré
  assert.equal(verdictOf(undefined), "nm");
});

// ── tallyModel ──────────────────────────────────────────────────────────────
const rec = (id, v) => {
  if (v === "pass") return { case_id: id, pass: true };
  if (v === "fail") return { case_id: id, pass: false };
  return { case_id: id, pass: null, inconclusive: true }; // nm
};

test("tallyModel : un case avec pass ET fail mesurés → flipped", () => {
  const runs = [[rec("x", "pass")], [rec("x", "fail")], [rec("x", "pass")]];
  const t = tallyModel(runs, ["x"]);
  assert.equal(t.byCase.x.flipped, true);
  assert.equal(t.byCase.x.nPass, 2);
  assert.equal(t.byCase.x.nFail, 1);
  assert.equal(t.byCase.x.measured, 3);
  assert.equal(t.byCase.x.passRate, 2 / 3);
  assert.deepEqual(t.flippedCases, ["x"]);
  assert.equal(t.validRuns, 3);
});

test("tallyModel : tout pass → stable (non flipped), passRate=1", () => {
  const runs = [[rec("x", "pass")], [rec("x", "pass")]];
  const t = tallyModel(runs, ["x"]);
  assert.equal(t.byCase.x.flipped, false);
  assert.equal(t.byCase.x.passRate, 1);
  assert.deepEqual(t.flippedCases, []);
});

test("tallyModel : non-mesurés exclus du flip (pass + nm ≠ flip)", () => {
  const runs = [[rec("x", "pass")], [rec("x", "nm")], [rec("x", "pass")]];
  const t = tallyModel(runs, ["x"]);
  assert.equal(t.byCase.x.flipped, false);
  assert.equal(t.byCase.x.nNm, 1);
  assert.equal(t.byCase.x.measured, 2);
  assert.equal(t.byCase.x.passRate, 1);
});

test("tallyModel : run entièrement null → 'nm' pour chaque case, validRuns décompté", () => {
  const runs = [[rec("x", "pass")], null];
  const t = tallyModel(runs, ["x"]);
  assert.deepEqual(t.byCase.x.seq, ["pass", "nm"]);
  assert.equal(t.byCase.x.measured, 1);
  assert.equal(t.validRuns, 1);
});

test("tallyModel : case absente d'un run mesuré → 'nm' pour ce run", () => {
  const runs = [[rec("x", "pass"), rec("y", "fail")], [rec("x", "fail")]]; // y manque au run 2
  const t = tallyModel(runs, ["x", "y"]);
  assert.deepEqual(t.byCase.y.seq, ["fail", "nm"]);
  assert.equal(t.byCase.y.measured, 1);
  assert.equal(t.byCase.x.flipped, true);
});

test("tallyModel : zéro run mesuré → passRate null, pas de flip, seq alignée", () => {
  const t = tallyModel([null, null], ["x"]);
  assert.equal(t.byCase.x.passRate, null);
  assert.equal(t.byCase.x.flipped, false);
  assert.equal(t.byCase.x.measured, 0);
  assert.equal(t.byCase.x.seq.length, 2);
  assert.equal(t.validRuns, 0);
});

// ── buildComparison + formatComparison ──────────────────────────────────────
test("buildComparison : flipCountByModel + lignes par case×modèle", () => {
  const tallies = {
    claude: tallyModel([[rec("x", "pass")], [rec("x", "fail")]], ["x"]),
    "claude-boby-static": tallyModel([[rec("x", "pass")], [rec("x", "pass")]], ["x"]),
  };
  const cmp = buildComparison(tallies, ["x"], ["claude", "claude-boby-static"]);
  assert.equal(cmp.flipCountByModel.claude, 1);
  assert.equal(cmp.flipCountByModel["claude-boby-static"], 0);
  assert.equal(cmp.rows.length, 1);
  assert.equal(cmp.rows[0].perModel[0].flipped, true);
  assert.equal(cmp.rows[0].perModel[1].flipped, false);
});

test("formatComparison : verdict THÈSE SOUTENUE quand produit < brut", () => {
  const tallies = {
    claude: tallyModel([[rec("x", "pass")], [rec("x", "fail")]], ["x"]),
    "claude-boby-static": tallyModel([[rec("x", "pass")], [rec("x", "pass")]], ["x"]),
  };
  const cmp = buildComparison(tallies, ["x"], ["claude", "claude-boby-static"]);
  const out = formatComparison(cmp, ["claude", "claude-boby-static"]);
  assert.match(out, /THÈSE SOUTENUE/);
});

test("formatComparison : verdict RÉFUTÉE quand produit > brut", () => {
  const tallies = {
    claude: tallyModel([[rec("x", "pass")], [rec("x", "pass")]], ["x"]),
    "claude-boby-static": tallyModel([[rec("x", "pass")], [rec("x", "fail")]], ["x"]),
  };
  const cmp = buildComparison(tallies, ["x"], ["claude", "claude-boby-static"]);
  assert.match(formatComparison(cmp, ["claude", "claude-boby-static"]), /THÈSE RÉFUTÉE/);
});

test("formatComparison : NON CONCLUANT si la case qui flippe n'est pas observable côté produit", () => {
  // brut x=PF (flip-observable) ; produit x=P· (1 seul mesuré → flip NON observable).
  const tallies = {
    claude: tallyModel([[rec("x", "pass")], [rec("x", "fail")]], ["x"]),
    "claude-boby-static": tallyModel([[rec("x", "pass")], [rec("x", "nm")]], ["x"]),
  };
  const cmp = buildComparison(tallies, ["x"], ["claude", "claude-boby-static"]);
  const out = formatComparison(cmp, ["claude", "claude-boby-static"]);
  assert.match(out, /NON CONCLUANT \(couverture par-case inégale\)/);
  assert.doesNotMatch(out, /THÈSE SOUTENUE/);
});

test("formatComparison : agrégat trompeur — produit compense sur une AUTRE case (Codex 2e tour)", () => {
  // Le piège exact : x flippe côté brut mais non-observable côté produit ; le produit
  // « compense » sa couverture agrégée en mesurant pleinement y. measuredByModel produit ≥ brut,
  // MAIS x est asymétrique → doit rester NON CONCLUANT, jamais SOUTENUE.
  const tallies = {
    claude: tallyModel([[rec("x", "pass"), rec("y", "pass")], [rec("x", "fail"), rec("y", "nm")]], ["x", "y"]),
    "claude-boby-static": tallyModel([[rec("x", "pass"), rec("y", "pass")], [rec("x", "nm"), rec("y", "pass")]], ["x", "y"]),
  };
  const cmp = buildComparison(tallies, ["x", "y"], ["claude", "claude-boby-static"]);
  // agrégat : produit mesure autant/plus que brut…
  assert.ok(cmp.measuredByModel["claude-boby-static"] >= cmp.measuredByModel.claude);
  const out = formatComparison(cmp, ["claude", "claude-boby-static"]);
  // …mais le verdict reste honnête (x non comparable).
  assert.match(out, /NON CONCLUANT \(couverture par-case inégale\)/);
  assert.doesNotMatch(out, /THÈSE SOUTENUE/);
});

test("formatComparison : couverture INÉGALE ≥2 des deux côtés → NON CONCLUANT (Codex 3e tour)", () => {
  // Le biais subtil : brut mesuré 5× sur x (flippe), produit mesuré 2× sur x (pas de flip).
  // Les deux ≥2, MAIS occasions de flip inégales → "moins de flips" produit = artefact de couverture.
  const tallies = {
    claude: tallyModel(
      [[rec("x", "pass")], [rec("x", "fail")], [rec("x", "pass")], [rec("x", "pass")], [rec("x", "pass")]],
      ["x"],
    ),
    "claude-boby-static": tallyModel(
      [[rec("x", "pass")], [rec("x", "pass")], [rec("x", "nm")], [rec("x", "nm")], [rec("x", "nm")]],
      ["x"],
    ),
  };
  const cmp = buildComparison(tallies, ["x"], ["claude", "claude-boby-static"]);
  assert.equal(cmp.rows[0].perModel[0].measured, 5); // brut 5
  assert.equal(cmp.rows[0].perModel[1].measured, 2); // produit 2 (≥2 mais inégal)
  const out = formatComparison(cmp, ["claude", "claude-boby-static"]);
  assert.match(out, /NON CONCLUANT \(couverture par-case inégale\)/);
  assert.match(out, /x\(5≠2\)/);
  assert.doesNotMatch(out, /THÈSE SOUTENUE/);
});

test("formatComparison : SOUTENUE seulement si la case flippante est observable des DEUX côtés", () => {
  // x mesuré ≥2 des deux côtés : brut flippe (PF), produit stable (PP) → soutenue légitime.
  const tallies = {
    claude: tallyModel([[rec("x", "pass")], [rec("x", "fail")]], ["x"]),
    "claude-boby-static": tallyModel([[rec("x", "pass")], [rec("x", "pass")]], ["x"]),
  };
  const cmp = buildComparison(tallies, ["x"], ["claude", "claude-boby-static"]);
  assert.match(formatComparison(cmp, ["claude", "claude-boby-static"]), /THÈSE SOUTENUE \(sur 1 case/);
});

test("formatComparison : RÉFUTÉE si produit flippe plus sur cases comparables", () => {
  const tallies = {
    claude: tallyModel([[rec("x", "pass")], [rec("x", "pass")]], ["x"]),
    "claude-boby-static": tallyModel([[rec("x", "pass")], [rec("x", "fail")]], ["x"]),
  };
  const cmp = buildComparison(tallies, ["x"], ["claude", "claude-boby-static"]);
  assert.match(formatComparison(cmp, ["claude", "claude-boby-static"]), /THÈSE RÉFUTÉE/);
});

test("formatComparison : NON CONCLUANT si aucune case observable ≥2 des deux côtés", () => {
  const tallies = {
    claude: tallyModel([[rec("x", "pass")], [rec("x", "nm")]], ["x"]),
    "claude-boby-static": tallyModel([[rec("x", "pass")], [rec("x", "nm")]], ["x"]),
  };
  const cmp = buildComparison(tallies, ["x"], ["claude", "claude-boby-static"]);
  const out = formatComparison(cmp, ["claude", "claude-boby-static"]);
  assert.match(out, /NON CONCLUANT : aucune case mesurée/);
});

test("formatComparison : pas de verdict thèse si une spec canonique manque", () => {
  const tallies = { claude: tallyModel([[rec("x", "pass")]], ["x"]) };
  const cmp = buildComparison(tallies, ["x"], ["claude"]);
  const out = formatComparison(cmp, ["claude"]);
  assert.doesNotMatch(out, /THÈSE/);
});
