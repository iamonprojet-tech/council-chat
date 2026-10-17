// Plan v3 2.5 — envoi d'une demande avec pièces jointes : créer la discussion,
// déposer chaque fichier, puis envoyer le message SEULEMENT si tout a réussi.
// Un échec laisse le brouillon intact ; le résultat par fichier dit quelle puce
// marquer en erreur. « Réessayer » rappelle la fonction avec les fichiers restants
// et `uploadedIds` (déjà déposés) : le message ne désigne que ces ids (`fileIds`).

export type UploadResult = { ok: true; id: string } | { ok: false; code: string };

export async function sendWithFiles<F>(opts: {
  files: F[];
  uploadedIds?: string[];
  ensureConversation: () => Promise<string>;
  upload: (conversationId: string, file: F) => Promise<UploadResult>;
  send: (conversationId: string, fileIds: string[]) => Promise<void | boolean>;
}): Promise<{ conversationId: string; results: UploadResult[]; sent: boolean }> {
  const conversationId = await opts.ensureConversation();
  const results: UploadResult[] = [];
  for (const file of opts.files) results.push(await opts.upload(conversationId, file));
  let sent = results.every((r) => r.ok);
  if (sent) sent = (await opts.send(conversationId, [...(opts.uploadedIds ?? []), ...results.flatMap((r) => (r.ok ? [r.id] : []))])) !== false;
  return { conversationId, results, sent };
}

type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** POST /api/conversations/:id/files — un fichier, corps brut. */
export async function uploadConversationFile(fetchImpl: FetchLike, conversationId: string, file: File): Promise<UploadResult> {
  let res: Response;
  try {
    res = await fetchImpl(`/api/conversations/${encodeURIComponent(conversationId)}/files`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/octet-stream", "x-file-name": encodeURIComponent(file.name) },
      body: file,
    });
  } catch {
    return { ok: false, code: "NETWORK_ERROR" };
  }
  const body = (await res.json().catch(() => null)) as { file?: { id?: unknown }; code?: unknown } | null;
  if (res.ok && typeof body?.file?.id === "string") return { ok: true, id: body.file.id };
  return { ok: false, code: typeof body?.code === "string" ? body.code : "UPLOAD_FAILED" };
}
