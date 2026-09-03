import type { ConnectorInfo } from "./types.ts";

/** Un agent sélectionnable doit être activé, sain et hors cooldown. */
export function isConnectorSelectable(
  connector: ConnectorInfo,
  now = Date.now(),
): boolean {
  if (!connector.enabled) return false;
  // `null` signifie « jamais sondé », pas « probablement sain ».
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
