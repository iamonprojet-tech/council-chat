// PR77 — Adapter factory registry.
//
// NEW : map { adapterId → factory } pour découpler la construction
// d'un adapter de son wiring dans routes.ts. Pour PR77 seul l'adapter
// `playwright` est inscrit ; les autres (tavily, filesystem,
// composio_github) restent câblés en dur dans routes.ts pour ne pas
// entrer en conflit avec PR-ISO qui touche aussi routes.ts/state.ts.
//
// IMPORTANT : ce module n'est volontairement PAS importé par routes.ts.
// L'intégration finale (remplacer le switch hardcodé par un lookup
// registry[id]()) est planifiée en PR77.1, après le merge de PR-ISO.
// Tant que ce TODO n'est pas fait, PlaywrightAdapter reste testable
// uniquement via ses propres tests unit/integration.

import type { ToolAdapter, McpServerId } from "./types.ts";
import { PlaywrightAdapter } from "./adapters/playwright.ts";

export type AdapterFactory = (config?: Record<string, unknown>) => ToolAdapter;

export const adapterRegistry: Partial<Record<McpServerId, AdapterFactory>> = {
  playwright: (_config) => new PlaywrightAdapter(),
};

/** Helper : récupère et instancie un adapter par id, ou undefined si non inscrit. */
export function createAdapter(
  id: McpServerId,
  config?: Record<string, unknown>,
): ToolAdapter | undefined {
  const factory = adapterRegistry[id];
  return factory ? factory(config) : undefined;
}
