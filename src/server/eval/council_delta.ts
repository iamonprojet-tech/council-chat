// 2.5+ — DELTA council-vs-solo : LE chiffre que Bibi demande.
//
// Question : « l'orchestration multi-IA GOUVERNÉE fait-elle mieux qu'un agent
// SEUL ? » Sur le volet REVUE, le mécanisme exact est l'agrégation de boby :
//   aggregateVerdict (projects/review.ts) = BLOCK>WARN>PASS → le council flagge
//   ssi AU MOINS UN membre flagge. Donc, mécaniquement :
//     - détection council = UNION des détections membres  (≥ n'importe quel solo)
//     - faux positifs council = UNION des FP membres        (≤ précision)
//   Le delta vit dans la tension entre ces deux : combien de VRAIS bugs en plus le
//   council attrape (gain) au prix de combien de FAUX positifs en plus (coût).
//
// Ce module est PUR (pas de réseau, pas de DB) : il prend les CaseResult déjà
// produits par le runner réel et en dérive solo/council/delta. Il réutilise la
// VRAIE aggregateVerdict de prod (pas une réimplémentation) pour rester fidèle.

import type { CaseResult } from "./neutral_bench.ts";
import { qualityMetrics } from "./neutral_bench.ts";
import type { AgentMetrics } from "./neutral_bench.ts";
import type { CouncilAgent, CouncilVerdict } from "../jobs/council-runner.ts";
// Source UNIQUE de la règle d'agrégation (module pur, zéro DB) → fidèle à la revue
// de prod (review.ts importe le même module) sans tirer la DB dans les tests.
import { aggregateVerdict } from "../projects/aggregate_verdict.ts";

const FLAGGED = (v: CouncilVerdict): boolean => v === "WARN" || v === "BLOCK";

export interface CaseCouncil {
  caseId: string;
  cls: "good" | "bad";
  expected: CouncilVerdict;
  /** Verdict agrégé du council (règle prod aggregateVerdict). */
  verdict: CouncilVerdict;
  flagged: boolean;
  /** Membres ayant flaggé (WARN/BLOCK) ce cas — attribution de la décorrélation. */
  flaggedBy: CouncilAgent[];
  /** Latence council = MAX des membres (boby lance en parallèle, Promise.all). */
  latencyMs: number;
  memberVerdicts: { agent: CouncilAgent; verdict: CouncilVerdict }[];
}

/**
 * Agrège, par cas, les votes des `members` en un verdict council via la règle de
 * prod. Retourne aussi l'attribution (qui a flaggé) et la latence parallèle.
 */
export function councilByCase(results: CaseResult[], members: CouncilAgent[]): CaseCouncil[] {
  const memberSet = new Set(members);
  const byCase = new Map<string, CaseResult[]>();
  for (const r of results) {
    if (!memberSet.has(r.agent)) continue;
    const arr = byCase.get(r.caseId) ?? [];
    arr.push(r);
    byCase.set(r.caseId, arr);
  }
  const out: CaseCouncil[] = [];
  for (const [caseId, rs] of byCase) {
    const first = rs[0]!;
    const verdict = aggregateVerdict(rs.map((r) => r.verdict)) as CouncilVerdict;
    const flaggedBy = rs.filter((r) => FLAGGED(r.verdict)).map((r) => r.agent);
    out.push({
      caseId,
      cls: first.cls,
      expected: first.expected,
      verdict,
      flagged: FLAGGED(verdict),
      flaggedBy,
      latencyMs: Math.max(...rs.map((r) => r.latencyMs)),
      memberVerdicts: rs.map((r) => ({ agent: r.agent, verdict: r.verdict })),
    });
  }
  return out;
}

/** Convertit l'agrégat council en CaseResult[] synthétiques (pour qualityMetrics). */
function councilToCaseResults(council: CaseCouncil[]): CaseResult[] {
  return council.map((c) => ({
    caseId: c.caseId,
    cls: c.cls,
    expected: c.expected,
    agent: "claude", // placeholder de type ; qualityMetrics n'utilise pas .agent
    verdict: c.verdict,
    flagged: c.flagged,
    exact: c.verdict === c.expected,
    latencyMs: c.latencyMs,
  }));
}

export interface DeltaCaseRef {
  caseId: string;
  /** Membres council ayant flaggé (pour les gains : qui a rattrapé le solo). */
  flaggedBy: CouncilAgent[];
  soloVerdict: CouncilVerdict;
  councilVerdict: CouncilVerdict;
}

export interface DeltaReport {
  soloAgent: CouncilAgent;
  members: CouncilAgent[];
  nBad: number;
  nGood: number;
  solo: AgentMetrics;
  council: Omit<AgentMetrics, "agent"> & { agent: "council" };
  delta: {
    /** Bugs flaggés par le council mais MANQUÉS par le solo (le gain brut). */
    extraBugsCaught: number;
    /** Bons flaggés à tort par le council mais PAS par le solo (le coût brut). */
    extraFalsePositives: number;
    detectionRatePts: number | null; // points de % (council - solo)
    falsePositiveRatePts: number | null;
  };
  /** Cas où le council attrape un bug que le solo rate (preuve du mécanisme). */
  gains: DeltaCaseRef[];
  /** Cas bons où le council crie au loup alors que le solo non (coût). */
  newFalsePositives: DeltaCaseRef[];
  /** Bugs ratés par TOUT LE MONDE (plafond honnête : le council n'est pas magique). */
  missedByAll: string[];
  /** Cas exclus du delta car le solo n'a pas répondu (transparence : audit Codex HIGH). */
  excludedSoloError: string[];
  cost: { soloCalls: number; councilCalls: number; soloAvgLatencyMs: number; councilAvgLatencyMs: number };
}

/**
 * Calcule le delta complet entre l'agent SOLO (défaut claude) et le council
 * (union des `members`). Tout est dérivé des CaseResult réels.
 */
export function computeDelta(
  results: CaseResult[],
  soloAgent: CouncilAgent,
  members: CouncilAgent[],
): DeltaReport {
  const soloResults = results.filter((r) => r.agent === soloAgent);
  const council = councilByCase(results, members);
  const councilResults = councilToCaseResults(council);

  const soloMetrics: AgentMetrics = { agent: soloAgent, ...qualityMetrics(soloResults) };
  const councilMetrics = { agent: "council" as const, ...qualityMetrics(councilResults) };

  // Index solo par caseId (verdict + flagged) pour la comparaison cas-à-cas.
  const soloByCase = new Map(soloResults.map((r) => [r.caseId, r]));

  const gains: DeltaCaseRef[] = [];
  const newFalsePositives: DeltaCaseRef[] = [];
  const missedByAll: string[] = [];
  // Cas exclus de la comparaison head-to-head car le solo n'a pas répondu (audit
  // Codex HIGH) : impossible de dire si le solo « a raté » s'il était indispo.
  const excludedSoloError: string[] = [];

  for (const c of council) {
    const solo = soloByCase.get(c.caseId);
    const soloVerdict = (solo?.verdict ?? "ERROR") as CouncilVerdict;
    // Le solo doit avoir RÉPONDU (PASS/WARN/BLOCK) pour qu'on compare la qualité.
    // ERROR (ou cas absent) = indisponibilité, PAS un raté → sinon on mesure la
    // disponibilité et on gonfle artificiellement extraBugsCaught/newFalsePositives.
    const soloAnswered = !!solo && solo.verdict !== "ERROR";
    const soloFlagged = soloAnswered && solo!.flagged;
    const ref: DeltaCaseRef = { caseId: c.caseId, flaggedBy: c.flaggedBy, soloVerdict, councilVerdict: c.verdict };

    if (!soloAnswered) excludedSoloError.push(c.caseId);

    if (c.cls === "bad") {
      // Gain = council flagge un bug que le solo (RÉPONDU) a raté.
      if (c.flagged && c.verdict !== "ERROR" && soloAnswered && !soloFlagged) gains.push(ref);
      // Raté par le council = council a répondu mais n'a pas flaggé (council flagge
      // ssi ≥1 membre flagge → non flaggé ⇒ aucun membre répondant ne l'a vu).
      if (!c.flagged && c.verdict !== "ERROR") missedByAll.push(c.caseId);
    } else {
      // Coût = council crie au loup sur un bon cas que le solo (RÉPONDU) laissait passer.
      if (c.flagged && c.verdict !== "ERROR" && soloAnswered && !soloFlagged) newFalsePositives.push(ref);
    }
  }

  const pts = (a: number | null, b: number | null): number | null =>
    a === null || b === null ? null : (a - b) * 100;

  // Coût latence council = moyenne, par cas, du MAX des membres (parallèle).
  const councilAvgLatencyMs =
    council.length === 0 ? 0 : Math.round(council.reduce((a, c) => a + c.latencyMs, 0) / council.length);

  const nBad = council.filter((c) => c.cls === "bad").length;
  const nGood = council.filter((c) => c.cls === "good").length;

  return {
    soloAgent,
    members,
    nBad,
    nGood,
    solo: soloMetrics,
    council: councilMetrics,
    delta: {
      extraBugsCaught: gains.length,
      extraFalsePositives: newFalsePositives.length,
      detectionRatePts: pts(councilMetrics.detectionRate, soloMetrics.detectionRate),
      falsePositiveRatePts: pts(councilMetrics.falsePositiveRate, soloMetrics.falsePositiveRate),
    },
    gains,
    newFalsePositives,
    missedByAll,
    excludedSoloError,
    cost: {
      soloCalls: soloResults.length,
      councilCalls: results.filter((r) => members.includes(r.agent)).length,
      soloAvgLatencyMs: soloMetrics.avgLatencyMs,
      councilAvgLatencyMs,
    },
  };
}

const pct = (x: number | null): string => (x === null ? "n/a" : `${(x * 100).toFixed(0)}%`);
const sec = (ms: number): string => `${(ms / 1000).toFixed(1)}s`;

/** Rapport markdown du delta — lisible, honnête (inclut le plafond missedByAll). */
export function formatDelta(d: DeltaReport): string {
  const L: string[] = [];
  L.push(`# Delta council-vs-solo — revue (2.5+)`);
  L.push(`Solo = \`${d.soloAgent}\` · Council = \`${d.members.join("+")}\` (union, règle prod aggregateVerdict).`);
  L.push(`Set : ${d.nBad} cas « mauvais » + ${d.nGood} cas « bons ».\n`);

  L.push(`| | détection (mauvais) | faux positifs (bons) | précision stricte | erreurs | latence |`);
  L.push(`|---|---|---|---|---|---|`);
  L.push(
    `| **solo (${d.soloAgent})** | ${pct(d.solo.detectionRate)} | ${pct(d.solo.falsePositiveRate)} | ` +
      `${pct(d.solo.strictAccuracy)} | ${d.solo.errors} | ${sec(d.cost.soloAvgLatencyMs)} |`,
  );
  L.push(
    `| **council (${d.members.length} lignées)** | ${pct(d.council.detectionRate)} | ${pct(d.council.falsePositiveRate)} | ` +
      `${pct(d.council.strictAccuracy)} | ${d.council.errors} | ${sec(d.cost.councilAvgLatencyMs)} (// max) |`,
  );

  const ptsStr = (p: number | null): string => (p === null ? "n/a" : `${p >= 0 ? "+" : ""}${p.toFixed(0)} pts`);
  L.push(`\n## LE CHIFFRE`);
  L.push(`- **+${d.delta.extraBugsCaught} bug(s) en plus** attrapé(s) par le council vs ${d.soloAgent} seul ` +
    `(${ptsStr(d.delta.detectionRatePts)} de détection).`);
  L.push(`- **Coût : +${d.delta.extraFalsePositives} faux positif(s)** en plus ` +
    `(${ptsStr(d.delta.falsePositiveRatePts)} de FP).`);
  L.push(`- **Coût compute : ${d.cost.councilCalls} appels** vs ${d.cost.soloCalls} (×${(d.cost.councilCalls / Math.max(1, d.cost.soloCalls)).toFixed(1)}).`);
  L.push(`- **Coût latence : ${sec(d.cost.councilAvgLatencyMs)}/cas** (max des membres en //) vs ${sec(d.cost.soloAvgLatencyMs)} solo.`);
  L.push(`- **Plafond honnête : ${d.missedByAll.length} bug(s) ratés par TOUT LE MONDE** (le council n'est pas magique).`);
  if (d.excludedSoloError.length > 0) {
    L.push(`- ⚠️ **${d.excludedSoloError.length} cas exclus** du delta (solo indispo/ERROR) : ${d.excludedSoloError.map((c) => `\`${c}\``).join(", ")}.`);
  }
  if (d.solo.errors !== d.council.errors) {
    L.push(`- ⚠️ Erreurs ASYMÉTRIQUES (solo=${d.solo.errors}, council=${d.council.errors}) → le delta peut être bruité.`);
  }

  if (d.gains.length > 0) {
    L.push(`\n## Gains (council attrape, ${d.soloAgent} rate) — mécanisme de décorrélation`);
    for (const g of d.gains) {
      L.push(`- \`${g.caseId}\` : ${d.soloAgent}→${g.soloVerdict}, council→${g.councilVerdict} (flaggé par : ${g.flaggedBy.join(", ") || "—"})`);
    }
  }
  if (d.newFalsePositives.length > 0) {
    L.push(`\n## Nouveaux faux positifs (council crie au loup, ${d.soloAgent} non)`);
    for (const f of d.newFalsePositives) {
      L.push(`- \`${f.caseId}\` : ${d.soloAgent}→${f.soloVerdict}, council→${f.councilVerdict} (flaggé par : ${f.flaggedBy.join(", ") || "—"})`);
    }
  }
  if (d.missedByAll.length > 0) {
    L.push(`\n## Ratés par tout le monde`);
    L.push(d.missedByAll.map((c) => `\`${c}\``).join(", "));
  }
  return L.join("\n");
}
