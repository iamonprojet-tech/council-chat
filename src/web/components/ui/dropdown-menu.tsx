// Adapté de Hermes Desktop (Nous Research), apps/desktop/src/components/ui/dropdown-menu.tsx,
// révision d923a5eb, licence MIT. Copyright (c) 2025 Nous Research.
// Voir THIRD_PARTY_NOTICES.md.
// Menu déroulant (Radix) : éléments de 30 px, raccourci écrit à droite, libellé
// de groupe en minuscules, séparateur d'un filet. Sans la recherche ni les
// sous-menus de Hermes (pas d'usage dans boby pour l'instant).

import { DropdownMenu as M } from "radix-ui";
import { type ComponentProps, useContext } from "react";
import { cn } from "../../lib/cn.ts";
import { InDialog } from "./dialog.tsx";
import { menuItemClass, menuItemFocusClass, menuLabelClass, menuMotionClass, menuSurfaceClass, overDialogClass } from "./menu.ts";
import { suppressTipOnMenuFocusRestore } from "./tooltip.tsx";

export const DropdownMenu = M.Root;
export const DropdownMenuTrigger = M.Trigger;
export const DropdownMenuGroup = M.Group;

export function DropdownMenuContent({ className, sideOffset = 4, collisionPadding = 8, onCloseAutoFocus, ...props }: ComponentProps<typeof M.Content>): React.ReactElement {
  return (
    <M.Portal>
      <M.Content
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        onCloseAutoFocus={(event) => {
          suppressTipOnMenuFocusRestore(event);
          onCloseAutoFocus?.(event);
        }}
        className={cn(menuSurfaceClass, useContext(InDialog) && overDialogClass, menuMotionClass, "max-h-(--radix-dropdown-menu-content-available-height)", className)}
        {...props}
      />
    </M.Portal>
  );
}

export function DropdownMenuItem({ className, tone, ...props }: ComponentProps<typeof M.Item> & { tone?: "danger" }): React.ReactElement {
  return <M.Item className={cn(menuItemClass, menuItemFocusClass, tone === "danger" && "text-danger [&_svg]:text-danger", className)} {...props} />;
}

export function DropdownMenuLabel({ className, ...props }: ComponentProps<typeof M.Label>): React.ReactElement {
  return <M.Label className={cn(menuLabelClass, className)} {...props} />;
}

export function DropdownMenuSeparator({ className, ...props }: ComponentProps<typeof M.Separator>): React.ReactElement {
  return <M.Separator className={cn("-mx-1! my-1! h-px bg-line", className)} {...props} />;
}

/** Raccourci écrit à droite de l'entrée (« ⌘⇧. »). */
export function DropdownMenuShortcut({ className, ...props }: ComponentProps<"span">): React.ReactElement {
  return <span className={cn("ml-auto! pl-4! text-meta text-ink-3", className)} {...props} />;
}
