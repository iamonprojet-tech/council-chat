// P2 v1 (frontier) — Pont entre les messages de débat et les modules
// consensus.ts / anonymous.ts (jusqu'ici morts, seulement chargés par smoke.ts).
//
// - opinionsFromMessages : messages débat → CouncilOpinion[] (stance heuristique).
// - buildConsensusReport : classifie (unanime / majoritaire / individuel).
// - consensusBanner       : bannière lisible pour l'UI + contexte juge.
// - anonymizedRound       : bloc Chatham House pour le round suivant.

import {
  classifyConsensus,
  type ConsensusReport,
  type CouncilOpinion,
} from "./consensus.ts";
import { anonymizeOpinions, formatForNextRound, type AnonymizationMap } from "./anonymous.ts";
import { extractStance } from "./stance.ts";

export interface MsgLike {
  author_id: string;
  author_name: string;
  content: string;
  status?: string;
}

/** Garde les messages "done" non vides, dérive la stance comme verdict. */
export function opinionsFromMessages(msgs: MsgLike[]): CouncilOpinion[] {
  return msgs
    .filter((m) => (m.status === undefined || m.status === "done") && m.content.trim().length > 0)
    .map((m) => ({
      agentId: m.author_id,
      verdict: extractStance(m.content),
      rationale: m.content,
    }));
}

export function buildConsensusReport(msgs: MsgLike[]): ConsensusReport {
  return classifyConsensus(opinionsFromMessages(msgs));
}

const TIER_ICON: Record<ConsensusReport["tier"], string> = {
  unanimous: "🟢",
  majority: "🟡",
  individual: "🔴",
};

/** Bannière humaine pour la bulle "Council" + le contexte juge. */
export function consensusBanner(report: ConsensusReport): string {
  return `${TIER_ICON[report.tier]} Consensus du council — ${report.summary}`;
}

/** Bloc anonymisé (Chatham House) prêt à préfixer un system prompt. */
export function anonymizedRound(
  msgs: MsgLike[],
  opts: { seed?: string } = {},
): { text: string; map: AnonymizationMap } {
  const { anonymous, map } = anonymizeOpinions(opinionsFromMessages(msgs), opts);
  return { text: formatForNextRound(anonymous), map };
}
