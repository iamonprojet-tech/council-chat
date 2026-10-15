// Adapté de Hermes Desktop (Nous Research), apps/desktop/src/components/ui/control.ts,
// révision d923a5eb, licence MIT. Copyright (c) 2025 Nous Research.
// Voir THIRD_PARTY_NOTICES.md.
import { cva } from "class-variance-authority";

// Forme commune des champs (Input, Textarea, puis Select en 1.2b). `!` : voir button.tsx.
export const controlVariants = cva(
  "w-full min-w-0 rounded-md border bg-surface px-2.5! font-ui! text-ui! text-ink-1 outline-none transition-[border-color,box-shadow] duration-(--dur-1) placeholder:text-ink-4 disabled:cursor-not-allowed disabled:opacity-50",
  {
    variants: {
      invalid: {
        false: "border-line-strong hover:border-ink-4 focus:border-accent focus:shadow-[0_0_0_3px_color-mix(in_srgb,var(--accent)_18%,transparent)]",
        true: "border-danger focus:shadow-[0_0_0_3px_color-mix(in_srgb,var(--danger)_18%,transparent)]",
      },
    },
    defaultVariants: { invalid: false },
  },
);
