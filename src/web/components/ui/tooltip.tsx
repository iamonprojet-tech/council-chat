// Adapté de Hermes Desktop (Nous Research), apps/desktop/src/components/ui/tooltip.tsx,
// révision d923a5eb, licence MIT. Copyright (c) 2025 Nous Research.
// Voir THIRD_PARTY_NOTICES.md.
// Infobulle `Tip` (Radix) : seulement sur les boutons-icônes et les éléments
// tronqués, jamais d'attribut `title` natif (SYSTEME v3 §1.4, §5.19). Ouverte
// après 200 ms, tout de suite pendant 300 ms après une autre ; au focus,
// seulement au clavier (un menu qui rend le focus à son bouton ne la rouvre pas).

import { Tooltip as T } from "radix-ui";
import { createContext, type FocusEvent, type ReactElement, type ReactNode, useContext } from "react";
import { cn } from "../../lib/cn.ts";
import { InDialog } from "./dialog.tsx";
import { overDialogClass } from "./menu.ts";

const Provided = createContext(false);

/** Un seul fournisseur à la racine : le délai « à chaud » vaut d'une infobulle à l'autre. */
export function TipProvider({ children }: { children: ReactNode }): ReactElement {
  return (
    <T.Provider delayDuration={200} skipDelayDuration={300} disableHoverableContent>
      <Provided.Provider value>{children}</Provided.Provider>
    </T.Provider>
  );
}

// `:focus-visible` seul ne suffit pas : après un menu parcouru au clavier puis
// un choix à la souris, Chromium le garde vrai. On retient le dernier geste.
let lastGesture: "pointer" | "keyboard" = "keyboard";
const returningMenuFocus = new WeakSet<Element>();

/** Radix rend le focus au bouton juste après onCloseAutoFocus, dans le même tour. */
export function suppressTipOnMenuFocusRestore(event: Event): void {
  if (!(event.target instanceof HTMLElement)) return;
  const triggerId = event.target.getAttribute("aria-labelledby");
  const trigger = triggerId && event.target.ownerDocument.getElementById(triggerId);
  if (!trigger) return;
  returningMenuFocus.add(trigger);
  queueMicrotask(() => returningMenuFocus.delete(trigger));
}

if (typeof window !== "undefined") {
  window.addEventListener("pointerdown", () => { lastGesture = "pointer"; }, true);
  window.addEventListener("keydown", () => { lastGesture = "keyboard"; }, true);
}
const keyboardOnly = (e: FocusEvent<HTMLElement>): void => {
  if (returningMenuFocus.has(e.currentTarget) || lastGesture === "pointer" || !e.currentTarget.matches(":focus-visible")) e.preventDefault();
};

export interface TipProps {
  /** Ce que fait l'élément, en mots. */
  label: ReactNode;
  side?: "top" | "right" | "bottom" | "left";
  /** Un seul élément focalisable : le bouton qui porte l'infobulle. */
  children: ReactElement;
  /** Vrai : la bulle ne s'ouvre pas (ex. titre qui tient en entier, rien à montrer de plus). */
  disabled?: boolean;
}

export function Tip({ label, side = "top", children, disabled = false }: TipProps): ReactElement {
  const inDialog = useContext(InDialog);
  const tip = (
    <T.Root open={disabled ? false : undefined}>
      <T.Trigger asChild onFocus={keyboardOnly}>{children}</T.Trigger>
      <T.Portal>
        <T.Content
          side={side}
          sideOffset={6}
          collisionPadding={8}
          data-slot="tip"
          className={cn(
            "z-(--z-popover)", inDialog && overDialogClass, "max-w-96 rounded-sm bg-ink-1 px-2! py-1! font-ui text-meta text-surface",
            "data-[state=delayed-open]:animate-[v3-pop-in_var(--dur-2)_var(--ease-out)] data-[state=closed]:animate-[v3-fade-out_var(--dur-1)_var(--ease-std)]",
          )}
        >
          {label}
        </T.Content>
      </T.Portal>
    </T.Root>
  );
  // Hors de l'application (page isolée), Radix exige un fournisseur : repli local.
  return useContext(Provided) ? tip : <TipProvider>{tip}</TipProvider>;
}
