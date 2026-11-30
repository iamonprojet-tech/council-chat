// Catalogue de services : séparer ce qui se branche réellement depuis l'écran de ce qui
// n'est qu'annoncé. Avant, les deux se présentaient pareil, avec le même bouton.

export interface CatalogueItem {
  id: string;
  status: "ready" | "pending" | "not_installed" | "disabled";
  /** Le serveur le pose à vrai seulement si la connexion se termine depuis l'écran aujourd'hui. */
  connectable?: boolean;
}

/** `available` : branchable depuis l'écran, ou déjà branché. `unavailable` : tout le reste. */
export function splitCatalogue<T extends CatalogueItem>(items: T[]): { available: T[]; unavailable: T[] } {
  const available: T[] = [];
  const unavailable: T[] = [];
  for (const item of items) (item.connectable === true || item.status === "ready" ? available : unavailable).push(item);
  return { available, unavailable };
}
