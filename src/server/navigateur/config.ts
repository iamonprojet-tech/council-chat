// Navigateur des IA : éteint tant que l'utilisateur ne l'a pas allumé (Réglages > Fonctions).
import { getSetting } from "../db.ts";

export function isNavigateurEnabled(): boolean {
  return getSetting("navigateur.enabled") === "true";
}
