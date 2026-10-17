// Modèle choisi par IA pour les prochains envois (id d'IA → id de modèle), gardé dans le
// navigateur. Absent = modèle par défaut de l'IA. `expert` : liste complète au lieu du seul
// modèle recommandé (reflet de `ui.expert.enabled`, posé par App).
import { create } from "zustand";
import type { ConnectorInfo } from "../lib/types.ts";

const KEY = "boby.models";
const read = (): Record<string, string> => {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    if (typeof v !== "object" || v === null || Array.isArray(v)) return {};
    return Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === "string"));
  } catch { return {}; }
};

interface ModelState {
  models: Record<string, string>;
  expert: boolean;
  setModel: (connector: string, model: string | null) => void;
  setExpert: (on: boolean) => void;
}

export const useModelStore = create<ModelState>((set) => ({
  models: read(),
  expert: false,
  setModel: (connector, model) => set((s) => {
    const next = { ...s.models };
    if (model === null) delete next[connector]; else next[connector] = model;
    try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* quota */ }
    return { models: next };
  }),
  setExpert: (expert) => set({ expert }),
}));

/** Choix à joindre à un envoi : seulement les IA du tour, seulement un modèle encore proposé par le serveur. */
export function modelsForSend(models: Record<string, string>, connectors: ConnectorInfo[], ids: string[]): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const id of ids) {
    const chosen = models[id];
    const c = connectors.find((x) => x.id === id);
    if (chosen && c?.models?.options.some((o) => o.id === chosen)) out[id] = chosen;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Modèles que le serveur résoudra : choix encore autorisé, sinon défaut annoncé. */
export function modelsForEstimate(models: Record<string, string>, connectors: ConnectorInfo[], ids: string[]): Record<string, string> {
  const chosen = modelsForSend(models, connectors, ids) ?? {};
  return Object.fromEntries(ids.flatMap(id => {
    const model = chosen[id] ?? connectors.find(c => c.id === id)?.models?.default;
    return model ? [[id, model]] : [];
  }));
}
