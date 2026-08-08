import type { ConnectorInfo } from "./types.ts";

/** Un connecteur interne ou désactivé ne doit jamais polluer l'espace utilisateur. */
export function isWorkspaceConnector(connector: ConnectorInfo): boolean {
  return connector.enabled && !connector.hideFromCouncil && connector.id !== "mock";
}

export function visibleWorkspaceConnectors(
  connectors: readonly ConnectorInfo[],
): ConnectorInfo[] {
  return connectors.filter(isWorkspaceConnector);
}

/**
 * Un état non encore vérifié reste utilisable : le premier appel constitue le
 * canari réel. En revanche, un health-check explicitement rouge retire l'agent
 * des sélections automatiques et des missions jusqu'à correction ou réactivation.
 */
export function availableWorkspaceConnectors(
  connectors: readonly ConnectorInfo[],
): ConnectorInfo[] {
  return visibleWorkspaceConnectors(connectors).filter(
    (connector) => connector.health?.ok !== false,
  );
}

export interface WorkspaceHealth {
  visible: number;
  checked: number;
  healthy: number;
  unavailable: number;
  pending: number;
  ratio: number;
}

/**
 * Les connecteurs non encore sondés ne sont pas comptés comme en panne.
 * Le registre backend sonde volontairement les CLI en série pour accélérer le
 * démarrage et économiser les quotas des abonnements.
 */
export function workspaceHealth(
  connectors: readonly ConnectorInfo[],
): WorkspaceHealth {
  const visibleConnectors = visibleWorkspaceConnectors(connectors);
  const checked = visibleConnectors.filter((connector) => connector.health !== null);
  const healthy = checked.filter((connector) => connector.health?.ok === true).length;
  const unavailable = checked.length - healthy;
  const pending = visibleConnectors.length - checked.length;

  return {
    visible: visibleConnectors.length,
    checked: checked.length,
    healthy,
    unavailable,
    pending,
    ratio: checked.length > 0 ? healthy / checked.length : 0,
  };
}
