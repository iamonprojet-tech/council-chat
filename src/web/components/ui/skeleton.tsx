// Adapté de Hermes Desktop (Nous Research), apps/desktop/src/components/ui/skeleton.tsx,
// révision d923a5eb, licence MIT. Copyright (c) 2025 Nous Research.
// Voir THIRD_PARTY_NOTICES.md.
import type { ComponentProps } from "react";

import { cn } from "../../lib/cn.ts";

/** Bloc de chargement aux dimensions du contenu attendu (l'appelant donne la taille).
 *  N'apparaît qu'après 150 ms, puis pulse en 1,2 s ; jamais le mot « Chargement »
 *  (SYSTEME v3 §1.5, §5.23). La zone qui charge porte `aria-busy`. */
export function Skeleton({ className, ...props }: Omit<ComponentProps<"div">, "title" | "children">) {
  return (
    <div
      aria-hidden
      className={cn(
        "rounded-sm bg-fill-active animate-[v3-appear_0s_150ms_both,v3-pulse_1.2s_var(--ease-std)_150ms_infinite] motion-reduce:animate-[v3-appear_0s_150ms_both]",
        className,
      )}
      data-slot="skeleton"
      {...props}
    />
  );
}
