// Contrôles automatiques d'un projet livré : sans IA et sans jamais exécuter le code de la page.
// Constats certains seulement (fichier absent, lien cassé…), jamais de goût.
import type { MissionFinding } from "./types.ts";

export interface ControleOptions {
  /** Libellés de boutons promis par les critères du plan (« Envoyer », « Appeler ») : absents de la page = constat. */
  boutons?: string[];
}

/** Projet gardé (chemins relatifs avec « / ») → constats. Remplacé par le chantier des contrôles. */
export function controler(_files: ReadonlyMap<string, Buffer>, _opts: ControleOptions = {}): MissionFinding[] {
  return [];
}
