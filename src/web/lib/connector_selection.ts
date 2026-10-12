import type { ConnectorInfo } from "./types.ts";

/** Un agent sélectionnable doit être activé, sain et hors cooldown. */
export function isConnectorSelectable(
  connector: ConnectorInfo,
  now = Date.now(),
): boolean {
  if (!connector.enabled) return false;
  // Un refus explicite prime sur une preuve ancienne ; seul un ancien serveur
  // dépourvu de ce champ conserve le contrat de santé historique.
  if (connector.request_ready === false) return false;
  if (connector.request_ready === true) return (connector.health?.cooldownUntil ?? 0) <= now &&
    connector.health?.available === true && connector.health.authenticated !== false &&
    connector.health.needsLogin !== true && connector.health.failed !== true;
  if (connector.health?.ok !== true) return false;
  if (
    connector.health.available === false ||
    connector.health.authenticated === false ||
    connector.health.inference_tested === false ||
    connector.health.failed === true
  ) return false;
  if ((connector.health?.cooldownUntil ?? 0) > now) return false;
  return true;
}

export function selectableConnectorIds(connectors: ConnectorInfo[], now = Date.now()): string[] {
  return connectors.filter((c) => isConnectorSelectable(c, now)).map((c) => c.id);
}

export function keepSelectableSelection(
  selected: string[],
  connectors: ConnectorInfo[],
  now = Date.now(),
): string[] {
  const allowed = new Set(selectableConnectorIds(connectors, now));
  return selected.filter((id) => allowed.has(id));
}
