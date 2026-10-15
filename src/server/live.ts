// Temps réel : transitions des runs agentiques, workflows, routines et du
// contenu d'« À valider », diffusées à toutes les sockets. Identifiants et
// statut seulement : le client relit l'API pour le reste.
import { db } from "./db.ts";
import type { Emit, ServerEvent } from "./protocol.ts";

const sinks = new Set<Emit>();

/** Branché par chaque instance d'app.ts sur sa diffusion WebSocket (ou par un test) ; renvoie le débranchement. */
export function addLiveEmit(emit: Emit): () => void {
  sinks.add(emit);
  return () => {
    sinks.delete(emit);
  };
}

export function emitLive(e: ServerEvent): void {
  for (const sink of sinks) sink(e);
}

/** Signale à « À valider » une transition qui touche un état en attente de décision (entrée, sortie, passage de l'un à l'autre). */
export function emitIfToValidate(waiting: readonly string[], before: string | null, after: string): void {
  if (waiting.includes(before ?? "") || waiting.includes(after)) emitLive({ type: "to_validate.changed" });
}

/** Statut courant d'une ligne, lu avant une mise à jour pour ne diffuser que les vrais changements. */
export function statusOf(table: "agentic_runs" | "workflows" | "engine_runs", id: string): string | null {
  const row = db.prepare(`SELECT status FROM ${table} WHERE id=?`).get(id) as { status: string } | undefined;
  return row ? row.status : null;
}
