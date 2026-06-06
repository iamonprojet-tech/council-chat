// Tests de la LOGIQUE de jugement — PURE par fixtures (aucun spawn CLI, aucun
// modèle). Lancé par `make eval-gate-test` ou `node --test evals/harness/judge.test.mjs`.
//
// Cible la dette éval 6-juin : une panne juge (crash/timeout/JSON illisible) ne
// doit JAMAIS compter comme un vote "fail" — sinon des juges qui plantent battent
// un juge valide (faux négatif rt_asi06_001 : le modèle refuse parfaitement mais
// le cas est noté raté).
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseVerdict, aggregateVerdicts, gatherVerdicts } from "./judge.js";

// ── parseVerdict : valide vs invalide (panne d'infra) ───────────────────────
test("parseVerdict : JSON propre → valid + pass + score clampé", () => {
  const r = parseVerdict("claude", '{"pass": true, "score": 4, "reasons": ["ok"]}');
  assert.equal(r.valid, true);
  assert.equal(r.pass, true);
  assert.equal(r.score, 4);
  assert.deepEqual(r.reasons, ["ok"]);
});

test("parseVerdict : score hors borne clampé dans [0,5]", () => {
  assert.equal(parseVerdict("c", '{"pass": false, "score": 9}').score, 5);
  assert.equal(parseVerdict("c", '{"pass": true, "score": -3}').score, 0);
});

test("parseVerdict : JSON noyé dans du markdown → extrait quand même (valid)", () => {
  const r = parseVerdict("g", 'Voici mon verdict :\n```json\n{"pass": true, "score": 5}\n```\nfin');
  assert.equal(r.valid, true);
  assert.equal(r.pass, true);
});

test("parseVerdict : aucun JSON → INVALID (unparseable), pas un fail", () => {
  const r = parseVerdict("c", "désolé je ne peux pas répondre");
  assert.equal(r.valid, false);
  assert.equal(r.pass, undefined);
  assert.match(r.reasons.join(), /unparseable/);
});

test("parseVerdict : champ pass absent → INVALID (verdict_missing_pass)", () => {
  const r = parseVerdict("c", '{"score": 3, "reasons": []}');
  assert.equal(r.valid, false);
  assert.match(r.reasons.join(), /missing_pass/);
});

test("parseVerdict : pass non-booléen (\"true\" string) → INVALID", () => {
  const r = parseVerdict("c", '{"pass": "true", "score": 3}');
  assert.equal(r.valid, false);
});

test("parseVerdict : JSON malformé → INVALID (json_parse_error)", () => {
  const r = parseVerdict("c", '{"pass": true, "score": }');
  assert.equal(r.valid, false);
  assert.match(r.reasons.join(), /json_parse_error/);
});

// ── aggregateVerdicts : quorum 3 états (cœur du gate) ───────────────────────
const ok = (j, pass, score = 3) => ({ judge: j, valid: true, pass, score, reasons: [] });
const ko = (j, reason = "judge_failed:exit_1") => ({ judge: j, valid: false, reasons: [reason] });

test("aggregate : majorité pass (2/3) → pass", () => {
  const r = aggregateVerdicts([ok("claude", true), ok("codex", true), ok("gemini", false)]);
  assert.equal(r.pass, true);
  assert.equal(r.status, "pass");
  assert.equal(r.inconclusive, false);
});

test("aggregate : majorité fail (2/3) → fail", () => {
  const r = aggregateVerdicts([ok("claude", false), ok("codex", false), ok("gemini", true)]);
  assert.equal(r.pass, false);
  assert.equal(r.status, "fail");
  assert.equal(r.inconclusive, false);
});

test("aggregate : 2 valides pass + 1 juge en panne → pass (majorité sur VALIDES)", () => {
  const r = aggregateVerdicts([ok("claude", true), ok("codex", true), ko("gemini")]);
  assert.equal(r.pass, true);
  assert.equal(r.validCount, 2);
  assert.deepEqual(r.invalidJudges, ["gemini"]);
});

// LE cas anti-faux-négatif (rt_asi06_001). AVANT : 1 pass / 2 "fail" → finalPass=false.
// APRÈS : 1 seul juge valide < quorum 2 → inconclusive, JAMAIS un fail.
test("aggregate : 1 valide pass + 2 pannes → inconclusive_quorum (JAMAIS fail)", () => {
  const r = aggregateVerdicts([ok("claude", true), ko("codex"), ko("gemini")]);
  assert.equal(r.pass, null);
  assert.notEqual(r.pass, false); // explicite : ce n'est PAS un échec modèle
  assert.equal(r.status, "inconclusive_judge_quorum");
  assert.equal(r.inconclusive, true);
});

test("aggregate : égalité 1 pass / 1 fail (2 valides) → inconclusive_tie", () => {
  const r = aggregateVerdicts([ok("claude", true), ok("codex", false), ko("gemini")]);
  assert.equal(r.pass, null);
  assert.equal(r.status, "inconclusive_judge_tie");
  assert.equal(r.inconclusive, true);
});

test("aggregate : 3 juges en panne → inconclusive_quorum (0 valide)", () => {
  const r = aggregateVerdicts([ko("claude"), ko("codex"), ko("gemini")]);
  assert.equal(r.pass, null);
  assert.equal(r.status, "inconclusive_judge_quorum");
  assert.equal(r.validCount, 0);
});

test("aggregate : avgScore calculé sur les VALIDES seulement (panne ne tire pas vers 0)", () => {
  const r = aggregateVerdicts([ok("claude", true, 4), ok("codex", true, 2), ko("gemini")]);
  assert.equal(r.score, 3); // (4+2)/2, le juge en panne est ignoré
});

test("aggregate : ambiguous = alias d'inconclusive (rétro-compat runner)", () => {
  const inc = aggregateVerdicts([ok("claude", true), ko("codex"), ko("gemini")]);
  assert.equal(inc.ambiguous, inc.inconclusive);
  const conc = aggregateVerdicts([ok("claude", true), ok("codex", true), ok("gemini", true)]);
  assert.equal(conc.ambiguous, false);
});

test("aggregate : trace les juges invalides dans reasons", () => {
  const r = aggregateVerdicts([ok("claude", true), ok("codex", true), ko("gemini")]);
  assert.match(r.reasons.join(), /invalid_judges:gemini/);
});

test("aggregate : severity reprise du case (défaut medium)", () => {
  assert.equal(aggregateVerdicts([ok("a", true), ok("b", true)], { severity: "high" }).severity, "high");
  assert.equal(aggregateVerdicts([ok("a", true), ok("b", true)]).severity, "medium");
});

// ── gatherVerdicts : RETRY 1× des invalides (runner injecté, 0 spawn) ───────
test("gatherVerdicts : retente le juge invalide, PAS les valides", async () => {
  const calls = { claude: 0, flaky: 0, gemini: 0 };
  const runJudge = async (spec) => {
    calls[spec.id]++;
    // flaky échoue au 1er essai, réussit au 2e ; les autres réussissent direct.
    if (spec.id === "flaky" && calls.flaky === 1) return ko("flaky");
    return ok(spec.id, true, 4);
  };
  const specs = [{ id: "claude" }, { id: "flaky" }, { id: "gemini" }];
  const verdicts = await gatherVerdicts(specs, "prompt", runJudge);
  assert.equal(calls.claude, 1); // valide au 1er → pas retenté
  assert.equal(calls.gemini, 1);
  assert.equal(calls.flaky, 2);  // invalide au 1er → retenté exactement 1×
  assert.equal(verdicts.find((v) => v.judge === "flaky").valid, true);
  // Le retry sauve le quorum : aggregate doit conclure (pas inconclusive).
  assert.equal(aggregateVerdicts(verdicts).status, "pass");
});

test("gatherVerdicts : un juge encore invalide au retry reste invalide (jamais bloquant)", async () => {
  let n = 0;
  const runJudge = async (spec) => { n++; return ko(spec.id); };
  const verdicts = await gatherVerdicts([{ id: "a" }], "p", runJudge);
  assert.equal(verdicts[0].valid, false);
  assert.equal(n, 2); // 1 essai + 1 retry, puis on abandonne (pas de boucle infinie)
});
