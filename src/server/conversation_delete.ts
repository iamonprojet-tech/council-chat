// Suppression définitive d'une discussion ARCHIVÉE : ses messages, ses fichiers et son projet.
// Les journaux (audit, runs) restent : ils ne portent que l'identifiant. Un site déjà mis en ligne reste en ligne.

import { rmSync } from "node:fs";
import { join } from "node:path";
import { db, getConversation } from "./db.ts";
import { dataRoot } from "./data_root.ts";
import { emitIfToValidate } from "./live.ts";
import { activeMission } from "./mission/store.ts";

export type DeleteOutcome = "deleted" | "missing" | "not_archived" | "running";

export function deleteConversationForever(id: string): DeleteOutcome {
  if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) return "missing";
  const conv = getConversation(id);
  if (!conv) return "missing";
  if (conv.archived_at == null) return "not_archived"; // deux gestes voulus : archiver, puis supprimer
  if (activeMission(id)) return "running"; // un projet confié travaille encore : le supprimer le laisserait écrire dans une discussion disparue
  // Messages et fiches de fichiers partent en cascade avec la ligne.
  db.prepare("DELETE FROM conversations WHERE id = ?").run(id);
  try { db.prepare("DELETE FROM mcp_conv_state WHERE conversation_id = ?").run(id); } catch { /* table créée à la demande */ }
  for (const dir of ["conversation-files", "conversation-projects"]) rmSync(join(dataRoot(), dir, id), { recursive: true, force: true });
  rmSync(join(dataRoot(), "conversation-projects", `${id}.nouveau`), { recursive: true, force: true }); // écriture du projet restée à moitié
  // Les projets confiés de la discussion partent avec elle (sinon un fantôme reste dans « À valider »).
  try {
    const prets = db.prepare("SELECT COUNT(*) AS n FROM missions_courtes WHERE conversation_id = ? AND state = 'ready'").get(id) as { n: number };
    db.prepare("DELETE FROM missions_courtes_projet WHERE id IN (SELECT id FROM missions_courtes WHERE conversation_id = ?)").run(id);
    db.prepare("DELETE FROM missions_courtes WHERE conversation_id = ?").run(id);
    if (prets.n > 0) emitIfToValidate(["ready"], "ready", "deleted");
  } catch { /* table créée à la demande */ }
  return "deleted";
}
