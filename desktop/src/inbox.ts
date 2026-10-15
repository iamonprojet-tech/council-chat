// Compteur « À valider » et demandes nouvelles, lus dans GET /api/day : la même
// source et le même total que le badge de l'interface web (shell_v2 dayStatus).

export interface InboxItem {
  id: string;
  title: string;
}

export interface Inbox {
  total: number;
  items: InboxItem[];
}

/** Réponse de /api/day → compteur ; `null` si elle ne dit rien d'exploitable (on garde l'ancien). */
export function parseDay(day: unknown): Inbox | null {
  const d = day as { ok?: unknown; to_validate?: { total?: unknown; items?: unknown } } | null;
  if (!d || typeof d !== "object" || d.ok !== true || !d.to_validate) return null;
  const total = d.to_validate.total;
  if (typeof total !== "number" || !Number.isInteger(total) || total < 0) return null;
  const raw: unknown[] = Array.isArray(d.to_validate.items) ? d.to_validate.items : [];
  const items: InboxItem[] = [];
  for (const r of raw) {
    const it = r as { id?: unknown; title?: unknown } | null;
    if (it && typeof it.id === "string" && typeof it.title === "string") items.push({ id: it.id, title: it.title });
  }
  return { total, items };
}

/**
 * Demandes apparues depuis la lecture précédente. À la première lecture (`seen`
 * nul), rien n'est « nouveau » : on n'inonde pas de notifications au démarrage.
 */
export function freshItems(seen: ReadonlySet<string> | null, items: InboxItem[]): InboxItem[] {
  if (!seen) return [];
  return items.filter((i) => !seen.has(i.id));
}

/** Texte du badge du Dock : vide à zéro, plafonné au-delà de 99. */
export function badgeText(total: number): string {
  if (total <= 0) return "";
  return total > 99 ? "99+" : String(total);
}
