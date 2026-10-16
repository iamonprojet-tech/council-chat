// Interface v3 : brouillon de la zone de saisie gardé au rechargement, par
// discussion (`null` : nouvelle demande pas encore envoyée). Stockage local du
// navigateur ; une écriture refusée (quota, mode privé) ne casse pas la saisie.

export const draftStoreKey = (conversationId: string | null): string => `boby.draft.${conversationId ?? "nouvelle"}`;

// `localStorage` lui-même peut lever (stockage bloqué) : il est lu dans le bloc protégé.
export function loadDraft(key: string, store?: Pick<Storage, "getItem">): string {
  try {
    return (store ?? localStorage).getItem(key) ?? "";
  } catch {
    return "";
  }
}

/** Un brouillon vide est effacé, pas gardé. */
export function saveDraft(key: string, text: string, store?: Pick<Storage, "setItem" | "removeItem">): void {
  try {
    const s = store ?? localStorage;
    if (text) s.setItem(key, text);
    else s.removeItem(key);
  } catch {
    /* quota ou stockage refusé */
  }
}
