// PR77 — Adapter registry (factories).
//
// Pattern Open/Closed pour l'ajout de nouveaux MCP adapters sans toucher
// au switch hardcodé de `routes.ts`. Pour PR77 le registry coexiste avec
// l'aiguillage existant — l'intégration finale (remplacer le switch par
// un lookup registry) sera faite en PR77.1 APRÈS merge de PR-ISO afin
// d'éviter tout conflit sur routes.ts/state.ts/gateway.ts.
//
// ATTENTION : ce module ne doit PAS être importé par routes.ts dans PR77.
// Importer ici uniquement depuis : adapters/*, types.ts, et les tests
// directs de l'adapter.

import type { ToolAdapter } from "./types.ts";
import { PlaywrightAdapter } from "./adapters/playwright.ts";

export interface AdapterFactory {
  (config?: Record<string, unknown>): ToolAdapter;
}

export const adapterRegistry: Record<string, AdapterFactory> = {
  playwright: (config) => new PlaywrightAdapter(config ?? {}),
};

/** Lookup type-safe avec erreur explicite si l'id n'est pas enregistré. */
export function createAdapter(id: string, config?: Record<string, unknown>): ToolAdapter {
  const factory = adapterRegistry[id];
  if (!factory) {
    throw new Error(`unknown adapter id: "${id}" (registered: ${Object.keys(adapterRegistry).join(", ")})`);
  }
  return factory(config);
}
