// Adapté de Hermes Desktop (Nous Research), apps/desktop/src/components/ui/kbd.tsx,
// révision d923a5eb, licence MIT. Copyright (c) 2025 Nous Research.
// Voir THIRD_PARTY_NOTICES.md.
import type { ComponentProps } from "react";

import { cn } from "../../lib/cn.ts";

/** Touche de clavier : `<Kbd>⌘</Kbd><Kbd>K</Kbd>`. */
export function Kbd({ className, ...props }: Omit<ComponentProps<"kbd">, "title">) {
  return (
    <kbd
      className={cn(
        "inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-sm border border-line-strong px-1! font-ui text-micro leading-none font-medium text-ink-2 select-none",
        className,
      )}
      data-slot="kbd"
      {...props}
    />
  );
}
