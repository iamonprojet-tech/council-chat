// Adapté de Hermes Desktop (Nous Research), apps/desktop/src/components/ui/popover.tsx,
// révision d923a5eb, licence MIT. Copyright (c) 2025 Nous Research.
// Voir THIRD_PARTY_NOTICES.md.
// Panneau flottant (Radix) : l'apparence du menu (variante « menu » de
// Hermes), sans flèche ni verre ; il s'ouvre depuis son déclencheur.

import { Popover as P } from "radix-ui";
import { type ComponentProps, useContext } from "react";
import { cn } from "../../lib/cn.ts";
import { InDialog } from "./dialog.tsx";
import { menuMotionClass, menuSurfaceClass, overDialogClass } from "./menu.ts";

export const Popover = P.Root;
export const PopoverTrigger = P.Trigger;
export const PopoverAnchor = P.Anchor;

export function PopoverContent({ className, align = "start", sideOffset = 4, collisionPadding = 8, ...props }: ComponentProps<typeof P.Content>): React.ReactElement {
  return (
    <P.Portal>
      <P.Content
        align={align}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        className={cn(menuSurfaceClass, useContext(InDialog) && overDialogClass, menuMotionClass, "w-72 p-2!", className)}
        {...props}
      />
    </P.Portal>
  );
}
