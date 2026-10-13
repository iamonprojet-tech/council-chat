// P2 v1 (frontier) — Extraction de "stance" (position) d'une réponse de débat.
//
// Les modules consensus.ts / anonymous.ts raisonnent sur des CouncilOpinion à
// verdict NORMALISÉ ({agentId, verdict, rationale}), mais le mode débat produit
// du texte libre. Ce module fait le pont : il dérive une stance grossière depuis
// le texte, pour donner au juge/Bibi une LECTURE STRUCTURELLE (où les IA
// convergent/divergent) — ce n'est PAS un jugement de vérité (cf. consensus.ts).
//
// Heuristique assumée (lexicale, FR + EN). Pas de LLM (déterministe, $0). Un
// classifieur LLM pourra le remplacer en P2.x si besoin de finesse.

export type Stance = "pour" | "contre" | "mitige" | "autre";

const KEYWORDS: Record<Exclude<Stance, "autre">, string[]> = {
  pour: [
    "d'accord", "je recommande", "favorable", "c'est une bonne",
    "il faut", "approve", "agree", "recommend", "yes ", "absolument",
    "tout à fait", "pertinent", "judicieux",
  ],
  contre: [
    "pas d'accord", "déconseille", "défavorable", "mauvaise idée",
    "il ne faut pas", "éviter", "reject", "disagree", "against",
    "risqué", "dangereux", "non,", "je m'oppose",
  ],
  mitige: [
    "ça dépend", "cela dépend", "nuance", "cependant", "toutefois",
    "partiellement", "mitigé", "compromis", "depends", "however",
    "à condition", "en partie",
  ],
};

/**
 * Dérive la stance d'un texte. Score par catégorie (nb d'occurrences de
 * mots-clés), max gagne ; égalité non nulle → "mitige" ; aucun → "autre".
 */
export function extractStance(text: string): Stance {
  if (typeof text !== "string" || text.trim().length === 0) return "autre";
  const explicit = text
    .trimStart()
    .match(/^(VRAI|FAUX|TRUE|FALSE)(?=$|[\s:;,.!?—–-])/iu)?.[1]
    ?.toUpperCase();
  if (explicit === "VRAI" || explicit === "TRUE") return "pour";
  if (explicit === "FAUX" || explicit === "FALSE") return "contre";
  const t = text.toLowerCase();
  const scores: Record<Exclude<Stance, "autre">, number> = { pour: 0, contre: 0, mitige: 0 };
  for (const [stance, words] of Object.entries(KEYWORDS) as Array<[Exclude<Stance, "autre">, string[]]>) {
    for (const w of words) {
      let idx = t.indexOf(w);
      while (idx !== -1) {
        scores[stance]++;
        idx = t.indexOf(w, idx + w.length);
      }
    }
  }
  const entries = Object.entries(scores) as Array<[Exclude<Stance, "autre">, number]>;
  const max = Math.max(...entries.map(([, n]) => n));
  if (max === 0) return "autre";
  const winners = entries.filter(([, n]) => n === max);
  if (winners.length > 1) return "mitige"; // signaux contradictoires
  return winners[0]![0];
}
