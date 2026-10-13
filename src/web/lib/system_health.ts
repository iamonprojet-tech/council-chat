import type { ConnectorInfo } from "./types.ts";
import { isConnectorSelectable } from "./connector_selection.ts";

/**
 * Santé du panneau Système : IA prêtes à répondre parmi les IA activées.
 * Même règle que le chat (`isConnectorSelectable`) : compter seulement les IA
 * sondées depuis moins de 15 min affichait « 0 % » pendant qu'une IA répondait.
 */
export function systemHealth(
  connectors: ConnectorInfo[],
  now = Date.now(),
): { ready: number; total: number; ratio: number } {
  const enabled = connectors.filter((c) => c.enabled);
  const ready = enabled.filter((c) => isConnectorSelectable(c, now)).length;
  return { ready, total: enabled.length, ratio: enabled.length > 0 ? ready / enabled.length : 0 };
}
