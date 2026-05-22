// Heuristique de détection d'approbation dans un texte court d'IA.
// Corrige le finding P2 logique du 22-mai : `.includes("approuve")` matchait
// "je n'approuve pas" comme une approbation. Reste approximatif tant qu'un
// vrai signal d'accord côté backend n'existe pas.

const APPROVAL_WORDS = ["approuve", "d'accord", "favorable", "valide", "correct"];

const NEGATION_PREFIXES = new Set([
  "pas",
  "non",
  "ne",
  "n'",
  "n’", // apostrophe typographique
  "aucun",
  "aucune",
  "rien",
  "jamais",
  "sans",
]);

export function isApprovalText(text: string): boolean {
  const lower = text.toLowerCase();
  for (const word of APPROVAL_WORDS) {
    let idx = 0;
    while ((idx = lower.indexOf(word, idx)) !== -1) {
      const before = lower.slice(Math.max(0, idx - 40), idx);
      const prevTokens = before.split(/[\s,;.!?]+/).filter(Boolean).slice(-3);
      const negated = prevTokens.some((t) => NEGATION_PREFIXES.has(t));
      if (!negated) return true;
      idx += word.length;
    }
  }
  return false;
}
