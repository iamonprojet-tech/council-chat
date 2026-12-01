// useDrawerFocus — focus management pour panneaux modaux/drawer.
//
// Audit A #20 : SettingsPanel et WorkOrderPanel n'avaient :
//  - aucun focus initial à l'ouverture (clavier perdu sur <body>)
//  - aucune fermeture par Escape (souris obligatoire)
//  - aucun focus trap (Tab pouvait sortir vers la page derrière)
//
// Ce hook prend une ref vers le container racine du drawer + un onClose,
// et au mount :
//  - focus le 1er élément focusable du drawer
//  - capture Escape → onClose()
//  - boucle le focus dans le drawer (Tab depuis le dernier → premier,
//    Shift+Tab depuis le premier → dernier)
//  - restaure le focus au précédent élément au unmount
//
// Le hook s'active dès qu'il est monté (le drawer doit être démonté
// pour fermer le trap — pattern conditionnel `{open && <Panel />}`).

import { useEffect, useRef, type RefObject } from "react";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

function getFocusable(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
    // Filtre les éléments invisibles (display:none, ancêtre fermé, etc.).
    .filter((el) => el.offsetParent !== null || el === document.activeElement);
}

export function useDrawerFocus(
  ref: RefObject<HTMLElement | null>,
  onClose: () => void,
  enabled?: boolean,
  trapFocus = true,
): void {
  if (enabled === undefined) enabled = true;
  // Un onClose recréé à chaque rendu du parent ne doit ni rejouer le focus initial ni la restitution.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!enabled) return;
    const root = ref.current;
    if (!root) return;

    // Capture le focus précédent pour restoration au unmount.
    const previouslyFocused =
      typeof document !== "undefined"
        ? (document.activeElement as HTMLElement | null)
        : null;

    // Focus initial : 1er focusable du drawer (ou le drawer lui-même si
    // tabindex="-1"). On préfère skipper le bouton close (souvent le 1er
    // au DOM mais pas l'action principale) ; on prend donc l'élément
    // d'index 1 s'il existe, sinon le 0.
    const focusables = getFocusable(root);
    const initial =
      focusables.length > 1 ? focusables[1] : focusables[0] ?? root;
    try {
      initial.focus({ preventScroll: true });
    } catch {
      /* élément non focusable, on ignore */
    }

    const handleKey = (e: KeyboardEvent): void => {
      // Spec 021 : une modale ouverte DANS le tiroir (AppDialog de confirmation)
      // gère seule Échap et Tab ; sinon Échap fermait tout le tiroir.
      if (Array.from(document.querySelectorAll("[aria-modal='true']")).some((modal) => modal !== root)) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        closeRef.current();
        return;
      }
      if (e.key !== "Tab" || !trapFocus) return;

      // Re-query à chaque Tab : la liste peut changer (drawer dynamique).
      const items = getFocusable(root);
      if (items.length === 0) {
        e.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement as HTMLElement | null;

      // Si le focus est hors du drawer (cas limite : clic souris ailleurs),
      // on le ramène dedans.
      if (!root.contains(active)) {
        e.preventDefault();
        first.focus({ preventScroll: true });
        return;
      }

      if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus({ preventScroll: true });
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus({ preventScroll: true });
      }
    };

    // Capture phase : on passe avant les handlers React (ex: Composer Enter).
    document.addEventListener("keydown", handleKey, true);

    return () => {
      document.removeEventListener("keydown", handleKey, true);
      if (previouslyFocused) {
        try {
          previouslyFocused.focus({ preventScroll: true });
        } catch {
          /* élément démonté */
        }
      }
    };
  }, [ref, enabled, trapFocus]);
}
