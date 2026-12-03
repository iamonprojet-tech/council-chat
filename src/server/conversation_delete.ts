// Suppression définitive d'une discussion ARCHIVÉE : ses messages, ses fichiers et son projet.
// Les journaux (audit, runs) restent : ils ne portent que l'identifiant. Un site déjà mis en ligne reste en ligne.

import { rmSync } from "node:fs";
import { join } from "node:path";
import { db, getConversation } from "./db.ts";
import { dataRoot } from "./data_root.ts";
import { emitIfToValidate } from "./live.ts";
import { log } from "./logger.ts";
import { activeMission } from "./mission/store.ts";

export type DeleteOutcome = "deleted" | "missing" | "not_archived" | "running";

export function deleteConversationForever(id: string): DeleteOutcome {
  if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) return "missing";
  const conv = getConversation(id);
  if (!conv) return "missing";
  if (conv.archived_at == null) return "not_archived"; // deux gestes voulus : archiver, puis supprimer
  if (activeMission(id)) return "running"; // un projet confié travaille encore : le supprimer le laisserait écrire dans une discussion disparue
  // Discussion, projets confiés et fiches partent ensemble : si l'un échoue, rien n'est supprimé (l'erreur remonte).
  // Messages et fiches de fichiers partent en cascade avec la ligne.
  const prets = (db.prepare("SELECT COUNT(*) AS n FROM missions_courtes WHERE conversation_id = ? AND state = 'ready'").get(id) as { n: number }).n;
  db.exec("BEGIN");
  try {
    db.prepare("DELETE FROM missions_courtes_projet WHERE id IN (SELECT id FROM missions_courtes WHERE conversation_id = ?)").run(id);
    db.prepare("DELETE FROM missions_courtes WHERE conversation_id = ?").run(id);
    db.prepare("DELETE FROM conversations WHERE id = ?").run(id);
    try { db.prepare("DELETE FROM mcp_conv_state WHERE conversation_id = ?").run(id); } catch { /* table créée à la demande */ }
    db.exec("COMMIT");
  } catch (err) { db.exec("ROLLBACK"); throw err; }
  // La discussion est déjà supprimée : un dossier qui résiste est journalisé, sans empêcher l'audit ni les autres dossiers.
  // `${id}.nouveau` : écriture du projet restée à moitié.
  for (const dir of [join("conversation-files", id), join("conversation-projects", id), join("conversation-projects", `${id}.nouveau`)]) {
    try { rmSync(join(dataRoot(), dir), { recursive: true, force: true }); }
    catch (err) { log("error", { scope: "conversation.delete.dir", id, dir, error: err instanceof Error ? err.message : String(err) }); }
  }
  if (prets > 0) emitIfToValidate(["ready"], "ready", "deleted"); // sinon un fantôme reste dans « À valider »
  return "deleted";
}
