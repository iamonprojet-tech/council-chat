// Consensus tiers Star Chamber — Phase 3 PR-A.
//
// Inspiré du pattern Mozilla Star Chamber : quand plusieurs IA
// répondent à la même question, on classifie les positions en
// 3 tiers de consensus :
//
//   1. UNANIME : toutes les IA sont d'accord → confiance maximale
//   2. MAJORITAIRE : majorité simple, dissensus marqué
//   3. INDIVIDUEL : chaque IA dit son truc, pas de convergence
//
// Cette classification n'est PAS un vote pondéré sur la "vérité"
// (un confidence-weighted voting arrivera en Phase 3 PR-B), c'est
// juste une lecture structurelle qui aide le juge/Bibi à voir où
// les IA convergent ou divergent.

/** Un avis donné par une IA. */
export interface CouncilOpinion {
  /** Id de l'agent (ex: "claude", "gemini", "codex"). */
  agentId: string;
  /** Verdict normalisé (ex: "approve", "reject", "needs-clarification"). */
  verdict: string;
  /** Justification libre (markdown ou texte). */
  rationale: string;
}

/** Tier de consensus calculé sur un ensemble d'opinions. */
export type ConsensusTier = "unanimous" | "majority" | "individual";

export interface ConsensusReport {
  tier: ConsensusTier;
  /** Nombre total d'opinions évaluées. */
  total: number;
  /** Répartition par verdict. */
  distribution: Record<string, number>;
  /**
   * Verdict majoritaire si tier !== "individual".
   * Pour "individual", c'est null.
   */
  majorityVerdict: string | null;
  /** Agents qui s'écartent du majoritaire (dissensus). */
  dissentingAgents: string[];
  /** Texte synthétique humain-lisible. */
  summary: string;
}

/**
 * Classifie un ensemble d'opinions selon le pattern Star Chamber.
 * Seuils :
 *   - unanimous = tous d'accord
 *   - majority  = >= 60% sur le même verdict (au moins 2 si 3 IA)
 *   - individual = sinon
 */
export function classifyConsensus(
  opinions: CouncilOpinion[],
): ConsensusReport {
  if (opinions.length === 0) {
    return {
      tier: "individual",
      total: 0,
      distribution: {},
      majorityVerdict: null,
      dissentingAgents: [],
      summary: "aucune opinion",
    };
  }

  const distribution: Record<string, number> = {};
  for (const o of opinions) {
    distribution[o.verdict] = (distribution[o.verdict] ?? 0) + 1;
  }

  const sorted = Object.entries(distribution).sort((a, b) => b[1] - a[1]);
  const [topVerdict, topCount] = sorted[0];
  const total = opinions.length;
  const topRatio = topCount / total;

  let tier: ConsensusTier;
  let majorityVerdict: string | null;
  let dissentingAgents: string[];

  if (topCount === total) {
    tier = "unanimous";
    majorityVerdict = topVerdict;
    dissentingAgents = [];
  } else if (topRatio >= 0.6) {
    tier = "majority";
    majorityVerdict = topVerdict;
    dissentingAgents = opinions
      .filter((o) => o.verdict !== topVerdict)
      .map((o) => o.agentId);
  } else {
    tier = "individual";
    majorityVerdict = null;
    dissentingAgents = opinions.map((o) => o.agentId);
  }

  return {
    tier,
    total,
    distribution,
    majorityVerdict,
    dissentingAgents,
    summary: buildSummary(tier, total, distribution, majorityVerdict, dissentingAgents),
  };
}

function buildSummary(
  tier: ConsensusTier,
  total: number,
  distribution: Record<string, number>,
  majorityVerdict: string | null,
  dissentingAgents: string[],
): string {
  if (tier === "unanimous") {
    return `Consensus UNANIME (${total}/${total}) : ${majorityVerdict}`;
  }
  if (tier === "majority") {
    const count = distribution[majorityVerdict ?? ""] ?? 0;
    return (
      `Consensus MAJORITAIRE (${count}/${total}) : ${majorityVerdict}. ` +
      `Dissensus : ${dissentingAgents.join(", ")}`
    );
  }
  const sorted = Object.entries(distribution)
    .sort((a, b) => b[1] - a[1])
    .map(([v, c]) => `${v}(${c})`)
    .join(", ");
  return `Pas de consensus (${total} opinions individuelles) : ${sorted}`;
}

/** Indique si on peut auto-procéder selon le tier et la policy. */
export function consensusAllowsAutoProceed(
  report: ConsensusReport,
  policy: { requireUnanimous: boolean },
): boolean {
  if (report.tier === "unanimous") return true;
  if (report.tier === "majority" && !policy.requireUnanimous) return true;
  return false;
}
