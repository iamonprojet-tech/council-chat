// Fichiers déposés dans une discussion, en attente du prochain envoi (le serveur les garde « en attente »
// jusqu'au message qui les désigne). Réponses du serveur traduites en français simple.
import { create } from "zustand";

export interface PendingFile { id: string; name: string }

interface State {
  byConversation: Record<string, PendingFile[]>;
  /** Fichiers encore locaux ; la clé vide désigne la nouvelle demande. */
  local: Record<string, File[]>;
  setLocal: (conversationId: string, files: File[]) => void;
  add: (conversationId: string, file: PendingFile) => void;
  remove: (conversationId: string, id: string) => void;
  /** Remplace la liste par ce que le serveur garde encore « en attente ». */
  reset: (conversationId: string, files: PendingFile[]) => void;
}

export const usePendingFiles = create<State>((set) => ({
  byConversation: {},
  local: {},
  setLocal: (c, files) => set((s) => ({ local: { ...s.local, [c]: files } })),
  add: (c, f) => set((s) => ({ byConversation: { ...s.byConversation, [c]: [...(s.byConversation[c] ?? []), f] } })),
  reset: (c, files) => set((s) => ({ byConversation: { ...s.byConversation, [c]: files } })),
  remove: (c, id) => set((s) => ({ byConversation: { ...s.byConversation, [c]: (s.byConversation[c] ?? []).filter((f) => f.id !== id) } })),
}));

/** Ids à joindre à l'envoi ; la liste est vidée (le serveur les rattache au message). */
export function takePendingFileIds(conversationId: string): string[] {
  const ids = (usePendingFiles.getState().byConversation[conversationId] ?? []).map((f) => f.id);
  if (ids.length > 0) usePendingFiles.setState((s) => ({ byConversation: { ...s.byConversation, [conversationId]: [] } }));
  return ids;
}

const REFUS: Record<string, string> = {
  FILE_TYPE_REFUSED: "ce type de fichier n'est pas accepté (PDF, Word, Excel, images, texte)",
  FILE_TOO_LARGE: "le fichier dépasse 20 Mo",
  TOO_MANY_FILES: "10 fichiers au maximum par message",
  QUOTA_EXCEEDED: "la place réservée aux fichiers de cette discussion est pleine",
  FILE_NAME_INVALID: "le nom du fichier n'est pas valable",
  NETWORK_ERROR: "connexion perdue, réessayez",
};
export const uploadRefusal = (code: string): string => REFUS[code] ?? "le fichier n'a pas pu être ajouté";

/** Relit les fichiers que le serveur n'a pas rattachés à un message (tour refusé, IA incompatible) : ils restent joints au prochain envoi. */
export async function reconcilePendingFiles(conversationId: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  try {
    const r = await fetchImpl(`/api/conversations/${encodeURIComponent(conversationId)}/files`, { credentials: "same-origin" });
    const body = (await r.json()) as { files?: { id: string; name: string; message_id: string | null }[] };
    if (r.ok && Array.isArray(body.files)) usePendingFiles.getState().reset(conversationId, body.files.filter((f) => f.message_id === null).map((f) => ({ id: f.id, name: f.name })));
  } catch { /* la liste locale reste telle quelle */ }
}
