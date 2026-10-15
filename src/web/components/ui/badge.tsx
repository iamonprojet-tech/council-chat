// Adapté de Hermes Desktop (Nous Research), apps/desktop/src/components/ui/badge.tsx,
// révision d923a5eb, licence MIT. Copyright (c) 2025 Nous Research.
// Voir THIRD_PARTY_NOTICES.md.
import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";

import { cn } from "../../lib/cn.ts";

// Étiquette sobre, en minuscules, jamais plus d'une par ligne.
const badgeVariants = cva("inline-flex h-5 w-fit shrink-0 items-center rounded-sm px-1.5! text-meta font-medium whitespace-nowrap lowercase", {
  variants: {
    tone: {
      neutral: "bg-fill-active text-ink-2",
      accent: "bg-accent-tint text-accent-hover", // `text-accent` sur ce fond : 4,05:1 en clair
      ok: "bg-ok-tint text-ok",
      danger: "bg-danger-tint text-danger",
    },
  },
  defaultVariants: { tone: "neutral" },
});

type BadgeProps = Omit<ComponentProps<"span">, "title"> & VariantProps<typeof badgeVariants>;

export function Badge({ className, tone, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ tone }), className)} data-slot="badge" {...props} />;
}
