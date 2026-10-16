// Modèles choisis par l'utilisateur pour le tour en cours (id d'IA → id de modèle). Posé par
// l'orchestrateur, lu par tout appel d'IA du tour : le conseil du moteur Projet comme les réponses directes.
import { AsyncLocalStorage } from "node:async_hooks";

const store = new AsyncLocalStorage<Record<string, string> | undefined>();

export const runWithTurnModels = <T>(models: Record<string, string> | undefined, fn: () => T): T => store.run(models, fn);
export const chosenModel = (connectorId: string): string | undefined => {
  const all = store.getStore();
  return all !== undefined && Object.hasOwn(all, connectorId) ? all[connectorId] : undefined;
};
