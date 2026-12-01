// Nom affiché d'un résultat de l'annuaire : l'annuaire est une source tierce, on ne montre jamais un identifiant technique.
interface Named { title: string; description: string }

/** Titre sans vrai nom (com.exemple/mcp) : on prend la première phrase de la description, coupée à un mot entier. */
export function shownName(h: Named): string {
  if (!/^\S*[./]\S*$/.test(h.title) || !h.description) return h.title;
  const first = h.description.split(/(?<=[.!?:])\s/)[0] ?? h.description;
  if (first.length <= 60) return first.replace(/[.:]$/, "");
  const cut = first.slice(0, 60);
  return cut.slice(0, Math.max(cut.lastIndexOf(" "), 20)).replace(/[\s,;:.-]+$/, "") + "…";
}
