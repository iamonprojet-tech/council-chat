// Règle d'agrégation des verdicts council — module PUR (zéro dépendance, zéro
// DB) pour être la SOURCE UNIQUE partagée par la revue de prod (review.ts) ET le
// benchmark/delta (eval/council_delta.ts) sans tirer la DB dans les tests.
//
// Sévérité : BLOCK > WARN > PASS > ERROR. Le council flagge ssi ≥1 vote flaggé.
// ERROR (agent indispo) n'est PAS un jugement : ignoré tant qu'un autre a répondu ;
// ERROR global seulement si TOUS sont ERROR.

export type Verdict = "PASS" | "WARN" | "BLOCK" | "ERROR";

export function aggregateVerdict(verdicts: ReadonlyArray<Verdict>): Verdict {
  if (verdicts.length === 0) return "ERROR";
  if (verdicts.includes("BLOCK")) return "BLOCK";
  if (verdicts.includes("WARN")) return "WARN";
  if (verdicts.every((v) => v === "ERROR")) return "ERROR";
  return "PASS";
}
