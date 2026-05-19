// test-project — mini-bibliothèque de fonctions sur les chaînes.
// Cible d'exécution pour la démo Council Chat.

/** Met la première lettre en majuscule. */
export function capitalize(text) {
  if (!text) return "";
  return text[0].toUpperCase() + text.slice(1);
}

/** Inverse une chaîne. */
export function reverse(text) {
  return [...String(text)].reverse().join("");
}

// TODO (démo) : ajouter slugify(text) — voir README.md.
