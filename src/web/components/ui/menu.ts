// Adapté de Hermes Desktop (Nous Research), apps/desktop/src/components/ui/menu.ts,
// révision d923a5eb, licence MIT. Copyright (c) 2025 Nous Research.
// Voir THIRD_PARTY_NOTICES.md.
// L'unique apparence d'une liste flottante (menu, sélecteur, liste d'un
// Popover) : on change le menu ici, jamais à l'appel (SYSTEME v3 §5.14).

export const menuSurfaceClass =
  "z-(--z-popover) min-w-48 overflow-y-auto rounded-lg border border-line bg-surface p-1! text-ui text-ink-2 shadow-(--shadow-pop) font-ui outline-none";

/** Niveau des surcouches ouvertes depuis un dialogue (au-dessus de `--z-modal`). */
export const overDialogClass = "z-[calc(var(--z-modal)+1)]";

/** Entrée et sortie : fondu + 4 px depuis l'ancre (styles/tokens.css, `v3-pop-in`). */
export const menuMotionClass = "data-[state=open]:animate-[v3-pop-in_var(--dur-2)_var(--ease-out)]";

export const menuItemClass =
  "relative flex h-[30px] cursor-default items-center gap-2 rounded-md px-2! outline-none select-none data-[disabled]:pointer-events-none data-[disabled]:text-ink-4 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-ink-3";

export const menuItemFocusClass = "focus:bg-fill-active focus:text-ink-1 data-[highlighted]:bg-fill-active data-[highlighted]:text-ink-1";

export const menuLabelClass = "px-2! pt-1.5! pb-1! text-meta font-medium text-ink-3";
