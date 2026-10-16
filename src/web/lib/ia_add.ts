// « Ajouter une IA » : ce que l'écran montre pour chaque IA, à partir de la liste du serveur
// et de l'état réel (sonde) déjà connu. Aucune valeur inventée.
import type { IaEntry } from "../../server/ia_routes.ts";
import { connectorStatus } from "./connector_status.ts";
import type { ConnectorInfo } from "./types.ts";

/** Une IA de la liste du serveur ; seuls des booléens disent si une clé existe. */
export type IaView = IaEntry & { keyStored?: boolean; keyOnServer?: boolean };

/** Résultat d'un test, en une phrase : « Répond. Vérifiée à 14:02. » ou la cause et l'action. */
export function testOutcome(info: ConnectorInfo): { ok: boolean; text: string } {
  const s = connectorStatus(info);
  return { ok: s.tone === "ok", text: `${info.displayName} : ${s.label}${s.hint ? ` — ${s.hint}` : ""}` };
}

/** Libellé du bouton de la ligne : une IA qui répond se « reconfigure », les autres s'« ajoutent ». */
export const rowAction = (info: ConnectorInfo | undefined): string => (info && connectorStatus(info).tone === "ok" ? "Reconfigurer" : "Ajouter");
