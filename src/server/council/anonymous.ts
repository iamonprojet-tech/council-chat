// Anonymous cross-review (Chatham House) — Phase 3 PR-B.
//
// Lors d'un débat multi-IA, le risque d'ancrage / sycophance est réel :
// si Claude voit "Codex pense X", il est tenté de céder par déférence.
// La règle de Chatham House (Mozilla Star Chamber Debate Mode) : on
// présente les opinions des autres SANS attribution dans le round
// suivant.
//
// Ce module fournit les utilitaires pour anonymiser un ensemble
// d'opinions avant de les présenter au tour suivant — chaque IA voit
// "Avis A, Avis B, Avis C" sans savoir qui les a écrits.

import type { CouncilOpinion } from "./consensus.ts";

/** Une opinion anonymisée, présentable au round suivant. */
export interface AnonymousOpinion {
  /** Label opaque (A, B, C, ...). */
  label: string;
  /** Le verdict normalisé. */
  verdict: string;
  /** La justification libre. */
  rationale: string;
}

/** Mapping pour debug/audit (jamais exposé aux IA participantes). */
export interface AnonymizationMap {
  /** label → agentId réel */
  reverse: Record<string, string>;
}

/**
 * Anonymise un ensemble d'opinions en mélangeant l'ordre et en
 * remplaçant les agentId par des labels A, B, C, ...
 *
 * Le mapping retourné est PRIVÉ (jamais à passer dans le prompt suivant).
 * Il sert uniquement à reconstruire l'attribution pour l'audit final.
 *
 * Algorithme : Fisher-Yates shuffle déterministe si seed fourni
 * (utile pour tests reproductibles).
 */
export function anonymizeOpinions(
  opinions: CouncilOpinion[],
  opts: { seed?: string } = {},
): { anonymous: AnonymousOpinion[]; map: AnonymizationMap } {
  if (opinions.length === 0) {
    return { anonymous: [], map: { reverse: {} } };
  }

  // Shuffle Fisher-Yates (optionnellement seedé pour tests).
  const indices = opinions.map((_, i) => i);
  const rng = opts.seed ? mulberry32(stringHash(opts.seed)) : Math.random;
  for (let i = indices.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [indices[i], indices[j]] = [indices[j], indices[i]];
  }

  const labels = labelsForCount(indices.length);
  const reverse: Record<string, string> = {};
  const anonymous: AnonymousOpinion[] = indices.map((origIdx, newIdx) => {
    const label = labels[newIdx];
    const op = opinions[origIdx];
    reverse[label] = op.agentId;
    return {
      label,
      verdict: op.verdict,
      rationale: op.rationale,
    };
  });

  return { anonymous, map: { reverse } };
}

/** Désanonymise pour audit final. Retourne agentId depuis label. */
export function reattribute(map: AnonymizationMap, label: string): string | null {
  return map.reverse[label] ?? null;
}

/**
 * Produit un texte de présentation pour le round suivant — utilisable
 * tel quel dans un prompt système.
 */
export function formatForNextRound(opinions: AnonymousOpinion[]): string {
  if (opinions.length === 0) {
    return "(aucune opinion antérieure)";
  }
  const lines: string[] = [
    "Avis du round précédent (anonymisés, ordre aléatoire) :",
    "",
  ];
  for (const op of opinions) {
    lines.push(`**Avis ${op.label} (verdict : ${op.verdict})**`);
    lines.push(op.rationale);
    lines.push("");
  }
  lines.push(
    "Tu ne connais PAS l'identité des auteurs. Critique le contenu " +
    "et la qualité du raisonnement, pas la source. Si un avis est " +
    "manifestement faux, dis-le et explique pourquoi.",
  );
  return lines.join("\n");
}

// --- Helpers internes ------------------------------------------------------

function labelsForCount(n: number): string[] {
  const result: string[] = [];
  for (let i = 0; i < n; i++) {
    // A, B, ..., Z, AA, AB, ...
    let v = i;
    let label = "";
    do {
      label = String.fromCharCode(65 + (v % 26)) + label;
      v = Math.floor(v / 26) - 1;
    } while (v >= 0);
    result.push(label);
  }
  return result;
}

// PRNG seedable pour tests reproductibles.
function mulberry32(a: number): () => number {
  return function (): number {
    let t = (a += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function stringHash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (h * 31 + s.charCodeAt(i)) | 0;
  }
  return h;
}
