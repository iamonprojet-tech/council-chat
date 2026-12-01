// Suppression définitive d'une discussion ARCHIVÉE : ses messages, ses fichiers et son projet.
// Les journaux (audit, runs) restent : ils ne portent que l'identifiant. Un site déjà mis en ligne reste en ligne.

import { rmSync } from "node:fs";
import { join } from "node:path";
import { db, getConversation } from "./db.ts";
import { dataRoot } from "./data_root.ts";

export type DeleteOutcome = "deleted" | "missing" | "not_archived";

export function deleteConversationForever(id: string): DeleteOutcome {
  if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) return "missing";
  const conv = getConversation(id);
  if (!conv) return "missing";
  if (conv.archived_at == null) return "not_archived"; // deux gestes voulus : archiver, puis supprimer
  // Messages et fiches de fichiers partent en cascade avec la ligne.
  db.prepare("DELETE FROM conversations WHERE id = ?").run(id);
  try { db.prepare("DELETE FROM mcp_conv_state WHERE conversation_id = ?").run(id); } catch { /* table créée à la demande */ }
  for (const dir of ["conversation-files", "conversation-projects"]) rmSync(join(dataRoot(), dir, id), { recursive: true, force: true });
  return "deleted";
}
