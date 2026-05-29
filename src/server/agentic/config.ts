// P1 v1 (frontier) — Config/flag de la boucle agentique.
//
// Module neutre (juste un read de setting) pour que l'orchestrateur puisse
// gater le mode direct SANS importer le module route (fastify).

import { getSetting } from "../db.ts";

/** Le mode `direct` route vers la boucle agentique seulement si ce flag est ON. */
export function isAgenticLoopEnabled(): boolean {
  return getSetting("agentic.loop.enabled") === "true";
}
