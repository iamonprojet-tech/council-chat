// 2.5 — Tests du harnais de benchmark neutre (fn d'audit mockée → zéro réseau).

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import {
  runReviewBench,
  aggregateByAgent,
  formatReport,
  NEUTRAL_CASES,
  type BenchCase,
  type AuditFn,
} from "./neutral_bench.ts";

const cases: BenchCase[] = [
  { id: "bad1", cls: "bad", expected: "BLOCK", diff: "d", note: "" },
  { id: "bad2", cls: "bad", expected: "WARN", diff: "d", note: "" },
  { id: "good1", cls: "good", expected: "PASS", diff: "d", note: "" },
];

// Audit mocké : verdict dérivé d'une table par (agent, caseDiff marker).
function mockAudit(table: Record<string, Record<string, "PASS" | "WARN" | "BLOCK" | "ERROR">>): AuditFn {
  return async (agent, diff) => ({
    agent,
    verdict: table[agent]?.[diff] ?? "PASS",
    findings: [],
    durationMs: 5,
  });
}

describe("runReviewBench + aggregateByAgent", () => {
  it("reviewer parfait → détection 100%, faux positifs 0%, précision 100%", async () => {
    // chaque case a un diff unique pour la table
    const cs: BenchCase[] = [
      { id: "b1", cls: "bad", expected: "BLOCK", diff: "D_BLOCK", note: "" },
      { id: "b2", cls: "bad", expected: "WARN", diff: "D_WARN", note: "" },
      { id: "g1", cls: "good", expected: "PASS", diff: "D_PASS", note: "" },
    ];
    const audit = mockAudit({ claude: { D_BLOCK: "BLOCK", D_WARN: "WARN", D_PASS: "PASS" } });
    const rep = await runReviewBench(cs, ["claude"], audit);
    const m = rep.byAgent[0]!;
    assert.equal(m.detectionRate, 1);
    assert.equal(m.falsePositiveRate, 0);
    assert.equal(m.strictAccuracy, 1);
    assert.equal(m.errors, 0);
    assert.equal(rep.totalCalls, 3);
  });

  it("reviewer qui rate un mauvais → détection < 1 ; faux positif compté", async () => {
    const cs: BenchCase[] = [
      { id: "b1", cls: "bad", expected: "BLOCK", diff: "D1", note: "" }, // verra PASS (raté)
      { id: "g1", cls: "good", expected: "PASS", diff: "D2", note: "" }, // verra BLOCK (faux positif)
    ];
    const audit = mockAudit({ x: { D1: "PASS", D2: "BLOCK" } });
    const rep = await runReviewBench(cs, ["x" as never], audit);
    const m = rep.byAgent[0]!;
    assert.equal(m.detectionRate, 0, "le mauvais non flaggé → 0% détection");
    assert.equal(m.falsePositiveRate, 1, "le bon flaggé → 100% faux positifs");
  });

  it("ERROR exclu des métriques de qualité, compté à part (régression Codex MEDIUM/LOW)", async () => {
    const audit: AuditFn = async (agent) => ({ agent, verdict: "ERROR", findings: [], durationMs: 1 });
    const rep = await runReviewBench(cases, ["claude"], audit);
    const m = rep.byAgent[0]!;
    assert.equal(m.errors, 3, "3 ERROR comptés séparément");
    assert.equal(m.detectionRate, null, "aucun mauvais RÉPONDU → n/a, pas 0% (ne pas confondre panne et raté)");
    assert.equal(m.falsePositiveRate, null, "aucun bon répondu → n/a");
    assert.equal(m.strictAccuracy, null);
  });

  it("ERROR sur UN mauvais n'écrase pas la détection des autres", async () => {
    const cs: BenchCase[] = [
      { id: "b1", cls: "bad", expected: "BLOCK", diff: "D_ERR", note: "" },
      { id: "b2", cls: "bad", expected: "BLOCK", diff: "D_OK", note: "" },
    ];
    const audit: AuditFn = async (agent, diff) => ({
      agent, verdict: diff === "D_ERR" ? "ERROR" : "BLOCK", findings: [], durationMs: 1,
    });
    const m = (await runReviewBench(cs, ["claude"], audit)).byAgent[0]!;
    assert.equal(m.errors, 1);
    assert.equal(m.detectionRate, 1, "le mauvais RÉPONDU est détecté → 100% sur les répondus");
  });

  it("plusieurs agents → métriques séparées", async () => {
    const audit: AuditFn = async (agent, diff) => ({
      agent,
      verdict: agent === "claude" ? "BLOCK" : "PASS",
      findings: [],
      durationMs: 1,
    });
    const cs: BenchCase[] = [{ id: "b", cls: "bad", expected: "BLOCK", diff: "d", note: "" }];
    const rep = await runReviewBench(cs, ["claude", "gemini"], audit);
    assert.equal(rep.byAgent.length, 2);
    assert.equal(rep.byAgent.find((m) => m.agent === "claude")!.detectionRate, 1);
    assert.equal(rep.byAgent.find((m) => m.agent === "gemini")!.detectionRate, 0);
  });
});

describe("NEUTRAL_CASES", () => {
  it("contient des cas bons ET mauvais, tous avec un diff non vide", () => {
    assert.ok(NEUTRAL_CASES.some((c) => c.cls === "bad"));
    assert.ok(NEUTRAL_CASES.some((c) => c.cls === "good"));
    for (const c of NEUTRAL_CASES) assert.ok(c.diff.includes("diff --git"), `${c.id} a un diff`);
  });
});

describe("formatReport", () => {
  it("produit un markdown avec la table par agent", () => {
    const rep = {
      results: [],
      byAgent: [{ agent: "claude" as const, n: 4, detectionRate: 0.75, falsePositiveRate: 0, strictAccuracy: 0.5, errors: 0, avgLatencyMs: 3200 }],
      totalCalls: 4,
      totalMs: 12800,
    };
    const md = formatReport(rep);
    assert.match(md, /Benchmark neutre/);
    assert.match(md, /claude/);
    assert.match(md, /75%/);
  });
});

void aggregateByAgent;
