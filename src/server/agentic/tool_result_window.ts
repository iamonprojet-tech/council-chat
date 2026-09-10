// Adaptation TypeScript du principe de fenêtre début/fin du collecteur Hermes
// (MIT, b2aa855b626ff8688eb34b95c60ee8b6a4af3679), sans dépendance à son runtime.
// Voir docs/decisions/HERMES_OUTPUT_NOTICE.md pour la provenance et la licence.

const OMISSION = "\n\n[SORTIE TRONQUÉE — début et fin conservés ; milieu omis. Extrait, pas un JSON complet.]\n\n";

/** Réduit un texte DÉJÀ neutralisé. Garde et marqueur entrent dans le plafond UTF-16. */
export function renderBoundedToolResult(text: string, cap: number, protectedPrefix: string): string {
  const prefix = `${protectedPrefix}\n\n`;
  if (!Number.isSafeInteger(cap) || cap < prefix.length) {
    throw new RangeError("Le plafond doit permettre la garde complète");
  }
  if (prefix.length + text.length <= cap) return prefix + text;
  const budget = cap - prefix.length - OMISSION.length;
  if (budget < 2) throw new RangeError("Le plafond doit permettre une coupure explicite");

  // Répartition heuristique ; aucune optimalité générale n'est revendiquée.
  let headEnd = Math.floor(budget / 2);
  let tailStart = text.length - (budget - headEnd);
  // Ne pas séparer une paire UTF-16 aux deux frontières de l'extrait.
  if (text.charCodeAt(headEnd - 1) >= 0xD800 && text.charCodeAt(headEnd - 1) <= 0xDBFF
    && text.charCodeAt(headEnd) >= 0xDC00 && text.charCodeAt(headEnd) <= 0xDFFF) headEnd--;
  if (text.charCodeAt(tailStart) >= 0xDC00 && text.charCodeAt(tailStart) <= 0xDFFF
    && text.charCodeAt(tailStart - 1) >= 0xD800 && text.charCodeAt(tailStart - 1) <= 0xDBFF) tailStart++;
  return prefix + text.slice(0, headEnd) + OMISSION + text.slice(tailStart);
}
