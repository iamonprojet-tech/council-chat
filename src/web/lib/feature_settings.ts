// Spec 021 — helpers purs de l'écran « Fonctions » (Réglages).

import type { FeatureState } from "../../server/features/catalog.ts";

export type { FeatureState };

export interface FeatureGroups {
  essentiel: FeatureState[];
  avance: FeatureState[];
}

export function groupFeatures(features: readonly FeatureState[]): FeatureGroups {
  return {
    essentiel: features.filter((f) => f.group === "essentiel"),
    avance: features.filter((f) => f.group === "avance"),
  };
}

/** Un réglage avancé ne change jamais sans confirmation explicite (le serveur l'exige aussi). */
export function needsConfirmation(feature: FeatureState): boolean {
  return feature.group === "avance";
}

/** « Sans effet tant que … est éteint » quand le réglage dont il dépend est OFF. */
export function dependencyNote(feature: FeatureState, all: readonly FeatureState[]): string | null {
  if (!feature.requires) return null;
  const parent = all.find((f) => f.key === feature.requires);
  if (!parent || parent.enabled) return null;
  return `Sans effet tant que « ${parent.label} » est éteint.`;
}

export function restartNote(feature: FeatureState): string | null {
  if (feature.restart_pending) return "Redémarre boby pour appliquer ce changement.";
  if (feature.restart_required) return "Prend effet au prochain redémarrage de boby.";
  return null;
}

export function confirmTitle(feature: FeatureState, next: boolean): string {
  return `${next ? "Allumer" : "Éteindre"} « ${feature.label} » ?`;
}

/** Remplace l'entrée renvoyée par le serveur dans la liste affichée. */
export function replaceFeature(features: readonly FeatureState[], updated: FeatureState): FeatureState[] {
  return features.map((f) => (f.key === updated.key ? updated : f));
}
