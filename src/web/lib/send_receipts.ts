import { newIdemKey } from "./api.ts";

/** Copies locales des demandes dont le message utilisateur n'a pas encore été relu sur le serveur. */
export interface PendingSend {
  requestId: string;
  text: string;
  fileIds: string[];
}

const keyPrefix = (target: string): string => "boby.send." + target + ".";
export const SEND_RECEIPTS_CHANGED = "boby.send-receipts-changed";

export function pendingSends(target: string): PendingSend[] {
  try {
    const prefix = keyPrefix(target);
    return Object.keys(localStorage).filter(key => key.startsWith(prefix)).flatMap(key => {
      try {
        const item = JSON.parse(localStorage.getItem(key) ?? "null");
        if (!item || typeof item.requestId !== "string" || key !== prefix + item.requestId ||
            typeof item.text !== "string" || !Array.isArray(item.fileIds) || !item.fileIds.every((id: unknown) => typeof id === "string")) return [];
        return [item as PendingSend];
      } catch { return []; }
    });
  } catch { return []; }
}

export function keepPendingSend(target: string, text: string, fileIds: string[]): PendingSend | null {
  try {
    const same = pendingSends(target).find(item => item.text === text &&
      item.fileIds.length === fileIds.length && item.fileIds.every(id => fileIds.includes(id)));
    const item = same ?? { requestId: newIdemKey(), text, fileIds };
    localStorage.setItem(keyPrefix(target) + item.requestId, JSON.stringify(item));
    window.dispatchEvent(new Event(SEND_RECEIPTS_CHANGED));
    return item;
  } catch { return null; }
}

/** Un reçu local arrive comme événement applicatif, celui d’un autre onglet comme suppression de la même clé. */
export function acknowledgesPendingSend(event: Event, target: string, requestId: string): boolean {
  const key = keyPrefix(target) + requestId;
  if (event.type === "storage") {
    const storage = event as StorageEvent;
    return storage.key === key && storage.newValue === null;
  }
  return (event as CustomEvent<string>).detail === key;
}

export function confirmPendingSend(target: string, requestId: string): void {
  try {
    const key = keyPrefix(target) + requestId;
    localStorage.removeItem(key);
    window.dispatchEvent(new CustomEvent(SEND_RECEIPTS_CHANGED, { detail: key }));
  } catch { /* La prochaine relecture réconciliera la copie. */ }
}

/** La déconnexion explicite efface aussi les brouillons des anciennes versions sur ce navigateur. */
export function clearChatDrafts(): void {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith("boby.send.") || key.startsWith("boby.draft.")) localStorage.removeItem(key);
    }
    window.dispatchEvent(new Event(SEND_RECEIPTS_CHANGED));
  } catch { /* Stockage déjà inaccessible. */ }
}
