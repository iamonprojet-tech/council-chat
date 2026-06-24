// Garde-fou de gouvernance PARTAGÉ — normalisation FAIL-CLOSED d'une décision
// d'approbation humaine (POST .../approve sur les routes moteur / agentique /
// workflows / relai conversation).
//
// Fix audit : plusieurs routes faisaient `=== "denied" ? "denied" : "approved"`
// → tout body vide/malformé/inconnu **approuvait** une action high-risk en pause
// (fail-OPEN). Un gate de gouvernance doit refuser par défaut : on n'approuve
// QUE sur un "approved"/"approve" explicite. Une seule source de vérité ici
// évite que les routes redivergent.

/**
 * Renvoie "approved" UNIQUEMENT si `raw` vaut exactement "approved" ou
 * "approve" ; sinon "denied" (y compris undefined / valeur inconnue / typo).
 */
export function normalizeApprovalDecision(raw: unknown): "approved" | "denied" {
  return raw === "approved" || raw === "approve" ? "approved" : "denied";
}
