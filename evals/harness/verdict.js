// Prédicats PARTAGÉS de classification d'un résultat d'éval (runner + gate).
// UNE seule source de vérité pour « non mesuré » → aucun chemin oublié qui ferait
// revenir le faux négatif (panne juge comptée comme échec modèle, dette éval 6-juin).
//
// Un résultat est INCONCLUSIVE (juge non fiable → à exclure de l'éligible, comme
// un skip executor) dès qu'un de ces signaux est présent :
//   - inconclusive === true : champ explicite (juge 3-états moderne)
//   - pass === null         : verdict tri-état même sans le flag (robustesse)
//   - ambiguous === true    : ancien champ legacy (split juge d'avant le 3-états ;
//     ces records avaient pass===false → ne plus les compter comme des fails)
export function isInconclusive(r) {
  return r.inconclusive === true || r.pass === null || r.ambiguous === true;
}

// ÉLIGIBLE = mesuré = ni skip executor, ni inconclusive juge. Seuls les éligibles
// entrent au dénominateur du pass_rate (un éligible a forcément pass === true|false).
export function isEligible(r) {
  return r.skipped !== true && !isInconclusive(r);
}
