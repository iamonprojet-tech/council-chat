import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import type { Message } from "../lib/types.ts";

import { fileTypeLabel } from "../lib/file_type_label.ts";

interface AttachedFile { id: string; name: string; type: string; message_id: string }
const Files = createContext<{ conversationId: string; files: AttachedFile[] }>({ conversationId: "", files: [] });

/** Une lecture par fil et par changement de message, commune aux deux rendus du chat. */
export function MessageFilesProvider({ messages, children }: { messages: Message[]; children: ReactNode }): React.ReactElement {
  const last = messages[messages.length - 1];
  const conversationId = last?.conversation_id ?? "";
  const refresh = `${messages.length}:${messages.filter((m) => m.status === "done").length}:${last?.status}`;
  const [loaded, setLoaded] = useState({ conversationId: "", files: [] as AttachedFile[] });
  useEffect(() => {
    let current = true;
    if (conversationId) void fetch(`/api/conversations/${encodeURIComponent(conversationId)}/files`, { credentials: "same-origin" })
      .then(async (r) => r.ok ? r.json() : null)
      .then((body: unknown) => {
        if (!current || body === null) return;
        const candidates = body && typeof body === "object" && "files" in body && Array.isArray(body.files) ? body.files : [];
        const files = candidates.filter((f): f is AttachedFile => f !== null && typeof f === "object"
          && [f.id, f.name, f.type, f.message_id].every((v) => typeof v === "string"));
        setLoaded({ conversationId, files });
      }).catch(() => { /* les liens déjà connus du même fil restent visibles */ });
    return () => { current = false; };
  }, [conversationId, refresh]);
  // Même avant l'effet suivant, les métadonnées de l'ancien fil restent invisibles.
  return <Files.Provider value={loaded.conversationId === conversationId ? loaded : { conversationId, files: [] }}>{children}</Files.Provider>;
}

export function MessageFiles({ message }: { message: Message }): React.ReactElement | null {
  const { conversationId, files } = useContext(Files);
  if (conversationId !== message.conversation_id) return null;
  const attached = files.filter((f) => f.message_id === message.id);
  if (attached.length === 0) return null;
  return <ul aria-label="Documents de ce message" style={{ listStyle: "none", padding: 0, display: "flex", flexWrap: "wrap", gap: 6 }}>
    {attached.map((f) => <li key={f.id}><a className="v2-chip" href={`/api/conversations/${encodeURIComponent(conversationId)}/files/${encodeURIComponent(f.id)}`} download>
      {f.name} · {fileTypeLabel(f.type)}
    </a></li>)}
  </ul>;
}
