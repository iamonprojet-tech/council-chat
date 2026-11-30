// Les serveurs d'outils ajoutés par l'utilisateur restent proposés aux IA tant que leur
// dernière vérification a moins de 24 h (callable.ts). Rien ne les revérifiait : un serveur
// en parfait état disparaissait donc des outils chaque jour, jusqu'à un clic sur « Tester ».
// Ici, une revérification discrète toutes les heures pour ceux qui approchent de l'échéance.

import { log } from "../../logger.ts";
import { discoverTools } from "./discovery.ts";
import { mcpExternalRoutesEnabled } from "./kill_switch.ts";
import { listMcpExternalServers } from "./registry_table.ts";

/** Au-delà, un serveur « prêt » est revérifié : la moitié de la durée de validité. */
export const RECHECK_AFTER_MS = 12 * 60 * 60 * 1000;
const TICK_MS = 60 * 60 * 1000;
const BOOT_DELAY_MS = 60_000;

type Probe = (serverId: string) => Promise<unknown>;

/**
 * Revérifie les serveurs « prêts » dont la dernière vérification date. Un échec ne retire
 * rien : le serveur garde ses outils jusqu'à son échéance normale et sera réessayé au passage
 * suivant (une coupure réseau d'une minute ne doit pas débrancher un outil).
 */
export async function recheckExternalServers(
  now: number = Date.now(),
  probe: Probe = (id) => discoverTools(id, { keepOnFailure: true }),
): Promise<{ checked: string[]; failed: string[] }> {
  const checked: string[] = [];
  const failed: string[] = [];
  if (!mcpExternalRoutesEnabled()) return { checked, failed };
  for (const server of listMcpExternalServers("ready")) {
    const seen = server.last_seen ? Date.parse(server.last_seen) : NaN;
    if (Number.isFinite(seen) && now - seen < RECHECK_AFTER_MS) continue;
    try {
      await probe(server.id);
      checked.push(server.id);
    } catch (err) {
      failed.push(server.id);
      log("event", { msg: "mcp.external.keep_alive.failed", server_id: server.id, error: String((err as Error).message ?? err).slice(0, 200) });
    }
  }
  if (checked.length > 0) log("event", { msg: "mcp.external.keep_alive", checked: checked.length, failed: failed.length });
  return { checked, failed };
}

let timer: NodeJS.Timeout | null = null;
let bootTimer: NodeJS.Timeout | null = null;

export function startExternalKeepAlive(): void {
  if (timer !== null || bootTimer !== null) return;
  const tick = (): void => { void recheckExternalServers().catch(() => undefined); };
  // Peu après le démarrage : un Mac éteint deux jours retrouve ses outils sans rien faire.
  bootTimer = setTimeout(() => {
    bootTimer = null;
    tick();
    timer = setInterval(tick, TICK_MS);
    timer.unref?.();
  }, BOOT_DELAY_MS);
  bootTimer.unref?.();
}

export function stopExternalKeepAlive(): void {
  if (bootTimer) { clearTimeout(bootTimer); bootTimer = null; }
  if (timer) { clearInterval(timer); timer = null; }
}
