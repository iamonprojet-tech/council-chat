// Liens entre l'Accueil et la coquille : l'emplacement de la zone de saisie du mode Simple (sous le bouton
// « Confier un projet »), et le focus rendu au bouton quand on revient d'une page projet.
import { createContext } from "react";

/** Fourni par la coquille : l'Accueil y déclare l'élément où la coquille pose la zone de saisie. */
export const AskSlot = createContext<(el: HTMLElement | null) => void>(() => undefined);

let refocus = false;
/** Retour d'une page projet : le bouton « Confier un projet » reprend le focus à son prochain affichage. */
export const refocusConfier = (): void => { refocus = true; };
/** Lu une seule fois par le bouton. */
export const takeRefocus = (): boolean => { const r = refocus; refocus = false; return r; };
