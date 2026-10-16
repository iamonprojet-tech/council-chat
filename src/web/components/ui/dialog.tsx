// Adapté de Hermes Desktop (Nous Research), apps/desktop/src/components/ui/dialog.tsx,
// révision d923a5eb, licence MIT. Copyright (c) 2025 Nous Research.
// Voir THIRD_PARTY_NOTICES.md.
// Dialogue (Radix) : rayon 12, ombre de surcouche, voile ; titre de section,
// description qui cite l'objet ; Échap annule et rend le focus à l'élément
// d'origine (Radix). Sans les volets ni le verre propres à Electron.

import { Dialog as D } from "radix-ui";
import { type ComponentProps, createContext, type ReactNode } from "react";
import { cn } from "../../lib/cn.ts";

export const Dialog = D.Root;
export const DialogTrigger = D.Trigger;
export const DialogClose = D.Close;

/** Vrai sous un dialogue : menus, panneaux et infobulles ouverts depuis lui passent au-dessus de son voile. */
export const InDialog = createContext(false);

export function DialogContent({ className, children, ...props }: ComponentProps<typeof D.Content>): React.ReactElement {
  return (
    <D.Portal>
      <D.Overlay className="fixed inset-0 z-(--z-modal) bg-scrim data-[state=open]:animate-[v3-fade-in_var(--dur-3)_var(--ease-out)]" />
      <D.Content
        className={cn(
          // Jamais plus haut que l'écran : au-delà, le dialogue défile (titre et actions restent atteignables).
          "fixed top-1/2 left-1/2 z-(--z-modal) max-h-[calc(100dvh-32px)] w-[min(440px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto",
          "rounded-xl bg-surface p-5! font-ui text-ink-1 shadow-(--shadow-overlay) outline-none",
          "data-[state=open]:animate-[v3-fade-in_var(--dur-3)_var(--ease-out)]",
          className,
        )}
        {...props}
      >
        <InDialog.Provider value>{children}</InDialog.Provider>
      </D.Content>
    </D.Portal>
  );
}

export function DialogTitle({ className, ...props }: ComponentProps<typeof D.Title>): React.ReactElement {
  return <D.Title className={cn("m-0! text-section font-semibold text-ink-1", className)} {...props} />;
}

export function DialogDescription({ className, ...props }: ComponentProps<typeof D.Description>): React.ReactElement {
  return <D.Description className={cn("mt-1.5! mb-0! text-ui text-ink-2", className)} {...props} />;
}

/** Actions en bas à droite ; l'action principale en dernier. */
export function DialogFooter({ children }: { children: ReactNode }): React.ReactElement {
  return <div className="mt-5! flex flex-wrap justify-end gap-2">{children}</div>;
}
