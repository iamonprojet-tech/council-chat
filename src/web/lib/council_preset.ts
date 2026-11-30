// Ordre de préférence : le trio d'origine, puis de quoi le compléter quand l'une des trois n'est pas connectée.
export const CORE_COUNCIL_IDS = ["claude", "codex", "kimi", "gemini", "grok_api"] as const;
const TEAM_SIZE = 3;

interface PresetConnector {
  id: string;
  displayName?: string;
  enabled: boolean;
  health?: {
    ok: boolean;
    available?: boolean;
    authenticated?: boolean | null;
    inference_tested?: boolean;
    failed?: boolean;
  } | null;
}

/** Les trois premières IA réellement prêtes, dans l'ordre de préférence, sans inventer un connecteur indisponible. */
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
  }).slice(0, TEAM_SIZE);
}

/** Libellé du bouton d'équipe : les IA réellement prêtes ; null s'il n'y a pas d'équipe à proposer. */
export function coreCouncilLabel(connectors: readonly PresetConnector[]): string | null {
  const names = resolveCoreCouncilIds(connectors).map((id) => connectors.find((c) => c.id === id)?.displayName ?? id);
  return names.length >= 2 ? `Équipe ${names.join(" · ")}` : null;
}
