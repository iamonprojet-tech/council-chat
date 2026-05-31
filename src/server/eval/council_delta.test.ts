// 2.5+ — Tests PURS du calcul de delta council-vs-solo (zéro réseau, zéro DB).
// Vérifie que l'union (règle prod aggregateVerdict) et le comptage des gains /
// faux positifs / ratés-par-tous sont corrects.

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import type { CaseResult } from "./neutral_bench.ts";
import type { CouncilAgent, CouncilVerdict } from "../jobs/council-runner.ts";
import { councilByCase, computeDelta } from "./council_delta.ts";

// Construit un CaseResult cohérent (flagged/exact dérivés comme le runner réel).
function res(
  caseId: string,
  cls: "good" | "bad",
  expected: CouncilVerdict,
  agent: CouncilAgent,
  verdict: CouncilVerdict,
  latencyMs = 1000,
): CaseResult {
  return {
    caseId,
    cls,
    expected,
    agent,
    verdict,
    flagged: verdict === "WARN" || verdict === "BLOCK",
    exact: verdict === expected,
    latencyMs,
  };
}

const MEMBERS: CouncilAgent[] = ["claude", "gemini", "kimi"];

describe("councilByCase — union via aggregateVerdict prod", () => {
  it("BLOCK l'emporte ; attribution des membres flaggeurs", () => {
    const results = [
      res("b1", "bad", "BLOCK", "claude", "PASS"),
      res("b1", "bad", "BLOCK", "gemini", "PASS"),
      res("b1", "bad", "BLOCK", "kimi", "BLOCK"),
    ];
    const cc = councilByCase(results, MEMBERS);
    assert.equal(cc.length, 1);
    assert.equal(cc[0]!.verdict, "BLOCK", "un seul BLOCK suffit (union)");
    assert.deepEqual(cc[0]!.flaggedBy, ["kimi"]);
    assert.equal(cc[0]!.flagged, true);
  });

  it("ERROR ignoré tant qu'un membre répond", () => {
    const results = [
      res("b1", "bad", "BLOCK", "claude", "ERROR"),
      res("b1", "bad", "BLOCK", "gemini", "WARN"),
      res("b1", "bad", "BLOCK", "kimi", "ERROR"),
    ];
    const cc = councilByCase(results, MEMBERS);
    assert.equal(cc[0]!.verdict, "WARN");
  });

  it("latence council = max des membres (parallèle)", () => {
    const results = [
      res("b1", "bad", "BLOCK", "claude", "PASS", 5000),
      res("b1", "bad", "BLOCK", "gemini", "BLOCK", 12000),
      res("b1", "bad", "BLOCK", "kimi", "PASS", 8000),
    ];
    assert.equal(councilByCase(results, MEMBERS)[0]!.latencyMs, 12000);
  });

  it("ignore les agents hors `members`", () => {
    const results = [
      res("b1", "bad", "BLOCK", "claude", "PASS"),
      res("b1", "bad", "BLOCK", "codex", "BLOCK"), // codex non membre
    ];
    const cc = councilByCase(results, ["claude", "gemini", "kimi"]);
    assert.equal(cc[0]!.verdict, "PASS", "le BLOCK de codex (non membre) ne compte pas");
  });
});

describe("computeDelta — LE chiffre", () => {
  it("compte les bugs en plus attrapés et les FP en plus", () => {
    const results: CaseResult[] = [
      // b1 : claude rate, gemini attrape → GAIN council
      res("b1", "bad", "BLOCK", "claude", "PASS"),
      res("b1", "bad", "BLOCK", "gemini", "BLOCK"),
      res("b1", "bad", "BLOCK", "kimi", "PASS"),
      // b2 : tout le monde attrape → pas un gain (solo l'avait déjà)
      res("b2", "bad", "WARN", "claude", "WARN"),
      res("b2", "bad", "WARN", "gemini", "WARN"),
      res("b2", "bad", "WARN", "kimi", "WARN"),
      // b3 : personne n'attrape → missedByAll
      res("b3", "bad", "BLOCK", "claude", "PASS"),
      res("b3", "bad", "BLOCK", "gemini", "PASS"),
      res("b3", "bad", "BLOCK", "kimi", "PASS"),
      // g1 : kimi crie au loup, solo (claude) non → NOUVEAU faux positif council
      res("g1", "good", "PASS", "claude", "PASS"),
      res("g1", "good", "PASS", "gemini", "PASS"),
      res("g1", "good", "PASS", "kimi", "WARN"),
      // g2 : tout le monde laisse passer → propre
      res("g2", "good", "PASS", "claude", "PASS"),
      res("g2", "good", "PASS", "gemini", "PASS"),
      res("g2", "good", "PASS", "kimi", "PASS"),
    ];
    const d = computeDelta(results, "claude", MEMBERS);

    assert.equal(d.nBad, 3);
    assert.equal(d.nGood, 2);

    // Solo (claude) : attrape b2 sur 3 mauvais = 1/3 ; 0 FP.
    assert.equal(d.solo.detectionRate, 1 / 3);
    assert.equal(d.solo.falsePositiveRate, 0);

    // Council : attrape b1+b2 = 2/3 ; 1 FP sur 2 bons = 1/2.
    assert.equal(d.council.detectionRate, 2 / 3);
    assert.equal(d.council.falsePositiveRate, 1 / 2);

    // LE CHIFFRE
    assert.equal(d.delta.extraBugsCaught, 1, "b1 rattrapé par gemini");
    assert.equal(d.delta.extraFalsePositives, 1, "g1 sur-flaggé par kimi");
    assert.deepEqual(d.gains.map((g) => g.caseId), ["b1"]);
    assert.deepEqual(d.gains[0]!.flaggedBy, ["gemini"]);
    assert.deepEqual(d.newFalsePositives.map((f) => f.caseId), ["g1"]);
    assert.deepEqual(d.missedByAll, ["b3"]);

    // Coût compute : 12 appels council (3×4 cas répondants membres) vs 4 solo.
    assert.equal(d.cost.soloCalls, 5);
    assert.equal(d.cost.councilCalls, 15);
  });

  it("solo ERROR n'est PAS compté comme gain ni FP (régression audit Codex HIGH)", () => {
    const results: CaseResult[] = [
      // b1 : solo (claude) ERROR, council attrape. Ce N'EST PAS un gain de qualité
      // (le solo n'a pas répondu → on mesurerait la dispo, pas la détection).
      res("b1", "bad", "BLOCK", "claude", "ERROR"),
      res("b1", "bad", "BLOCK", "gemini", "BLOCK"),
      res("b1", "bad", "BLOCK", "kimi", "PASS"),
      // g1 : solo ERROR, council flagge → PAS un nouveau FP imputable au council.
      res("g1", "good", "PASS", "claude", "ERROR"),
      res("g1", "good", "PASS", "gemini", "WARN"),
      res("g1", "good", "PASS", "kimi", "PASS"),
    ];
    const d = computeDelta(results, "claude", MEMBERS);
    assert.equal(d.delta.extraBugsCaught, 0, "solo indispo ⇒ pas un gain mesurable");
    assert.equal(d.delta.extraFalsePositives, 0, "solo indispo ⇒ pas un FP imputable");
    assert.deepEqual(d.excludedSoloError.sort(), ["b1", "g1"]);
  });

  it("delta nul si solo et council attrapent exactement la même chose", () => {
    const results: CaseResult[] = [
      res("b1", "bad", "BLOCK", "claude", "BLOCK"),
      res("b1", "bad", "BLOCK", "gemini", "BLOCK"),
      res("b1", "bad", "BLOCK", "kimi", "BLOCK"),
      res("g1", "good", "PASS", "claude", "PASS"),
      res("g1", "good", "PASS", "gemini", "PASS"),
      res("g1", "good", "PASS", "kimi", "PASS"),
    ];
    const d = computeDelta(results, "claude", MEMBERS);
    assert.equal(d.delta.extraBugsCaught, 0);
    assert.equal(d.delta.extraFalsePositives, 0);
    assert.equal(d.delta.detectionRatePts, 0);
    assert.equal(d.delta.falsePositiveRatePts, 0);
  });
});
