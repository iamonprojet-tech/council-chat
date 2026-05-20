// Confidence-weighted voting — Phase 3 PR-B.
//
// Inspiré de ReConcile (OpenReview 2024) et Dynamic Weighted Consensus
// (Springer 2026). Chaque IA déclare sa confiance (0-1) dans sa propre
// position ; le vote final pondère par cette confiance.
//
// WARNING IMPORTANT (à intégrer dans toute UI exposant ce module) :
//
//   Les modèles peuvent être très confiants et faux. Ce mécanisme
//   améliore la précision en MOYENNE, mais ne remplace pas le
//   jugement humain sur les sujets ambigus.
//
// Le vote pondéré doit toujours être COMPLÉTÉ par le tier de consensus
// (consensus.ts) pour signaler les cas de dissensus marqué.

import type { CouncilOpinion } from "./consensus.ts";

export interface ConfidentOpinion extends CouncilOpinion {
  /** Confiance auto-déclarée par l'IA, entre 0 (incertain) et 1 (certain). */
  confidence: number;
}

export interface ConfidenceVoteReport {
  /** Verdict gagnant pondéré. Null si aucun verdict ne dépasse le seuil. */
  winner: string | null;
  /** Score pondéré par verdict (somme des confiances). */
  weightedScores: Record<string, number>;
  /** Ratio du score gagnant sur le total (entre 0 et 1). */
  winnerRatio: number;
  /** Niveau de confiance global de la décision. */
  confidence: "high" | "medium" | "low";
  /** Texte synthétique humain-lisible. */
  summary: string;
  /** Warning à afficher à l'UI sur la fiabilité du vote. */
  warning: string;
}

const HIGH_THRESHOLD = 0.7;
const MEDIUM_THRESHOLD = 0.55;

/**
 * Calcule le verdict gagnant en agrégeant les confidences par verdict.
 * Retourne aussi le ratio (score gagnant / total) qui permet à l'UI
 * de modérer son affichage selon la marge.
 */
export function tallyConfidenceVote(
  opinions: ConfidentOpinion[],
): ConfidenceVoteReport {
  if (opinions.length === 0) {
    return {
      winner: null,
      weightedScores: {},
      winnerRatio: 0,
      confidence: "low",
      summary: "aucune opinion",
      warning: STANDARD_WARNING,
    };
  }

  const weightedScores: Record<string, number> = {};
  let total = 0;
  for (const op of opinions) {
    const w = clamp01(op.confidence);
    weightedScores[op.verdict] = (weightedScores[op.verdict] ?? 0) + w;
    total += w;
  }

  if (total === 0) {
    return {
      winner: null,
      weightedScores,
      winnerRatio: 0,
      confidence: "low",
      summary: "toutes les confidences sont 0",
      warning: STANDARD_WARNING,
    };
  }

  const sorted = Object.entries(weightedScores).sort((a, b) => b[1] - a[1]);
  const [topVerdict, topScore] = sorted[0];
  const winnerRatio = topScore / total;

  let confidence: "high" | "medium" | "low";
  if (winnerRatio >= HIGH_THRESHOLD) confidence = "high";
  else if (winnerRatio >= MEDIUM_THRESHOLD) confidence = "medium";
  else confidence = "low";

  return {
    winner: topVerdict,
    weightedScores,
    winnerRatio,
    confidence,
    summary: buildSummary(topVerdict, winnerRatio, weightedScores, opinions),
    warning: STANDARD_WARNING,
  };
}

/**
 * Combine consensus tier + confidence vote pour un verdict robuste.
 * - Si tier=unanimous → toujours fort
 * - Si tier=majority et confidence vote=high → fort
 * - Si tier=majority et confidence vote=medium → modéré
 * - Si tier=majority et confidence vote=low → ne pas auto-procéder
 * - Si tier=individual → ne jamais auto-procéder
 */
export function combinedConfidence(
  tier: "unanimous" | "majority" | "individual",
  voteConfidence: "high" | "medium" | "low",
): "strong" | "moderate" | "weak" {
  if (tier === "unanimous") return "strong";
  if (tier === "majority" && voteConfidence === "high") return "strong";
  if (tier === "majority" && voteConfidence === "medium") return "moderate";
  return "weak";
}

const STANDARD_WARNING =
  "⚠️ Les modèles peuvent être confiants et faux. " +
  "Ce vote pondéré aide en MOYENNE mais ne remplace pas un humain " +
  "sur les sujets ambigus.";

function clamp01(x: number): number {
  if (!Number.isFinite(x)) return 0;
  if (x < 0) return 0;
  if (x > 1) return 1;
  return x;
}

function buildSummary(
  winner: string,
  ratio: number,
  scores: Record<string, number>,
  opinions: ConfidentOpinion[],
): string {
  const total = opinions.length;
  const winners = opinions.filter((o) => o.verdict === winner).length;
  const avgConf = opinions.length > 0
    ? opinions.reduce((s, o) => s + clamp01(o.confidence), 0) / opinions.length
    : 0;
  const distribution = Object.entries(scores)
    .sort((a, b) => b[1] - a[1])
    .map(([v, s]) => `${v}:${s.toFixed(2)}`)
    .join(", ");
  return (
    `Verdict pondéré : ${winner} ` +
    `(ratio ${(ratio * 100).toFixed(0)}%, ` +
    `${winners}/${total} IA, confiance moyenne ${avgConf.toFixed(2)}). ` +
    `Distribution : ${distribution}`
  );
}
