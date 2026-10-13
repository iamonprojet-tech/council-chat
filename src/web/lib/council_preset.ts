export const CORE_COUNCIL_IDS = ["claude", "codex", "kimi"] as const;

interface PresetConnector {
  id: string;
  enabled: boolean;
  health?: {
    ok: boolean;
    available?: boolean;
    authenticated?: boolean | null;
    inference_tested?: boolean;
    failed?: boolean;
  } | null;
}

/** Sélectionne le trio demandé sans inventer un connecteur indisponible. */
export function resolveCoreCouncilIds(
  connectors: readonly PresetConnector[],
): string[] {
  const byId = new Map(connectors.map((connector) => [connector.id, connector]));
  return CORE_COUNCIL_IDS.filter((id) => {
    const connector = byId.get(id);
    return connector?.enabled === true &&
      connector.health?.ok === true &&
      connector.health.available === true &&
      connector.health.authenticated === true &&
      connector.health.inference_tested === true &&
      connector.health.failed !== true;
  });
}
