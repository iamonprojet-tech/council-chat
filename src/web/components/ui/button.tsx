// Adapté de Hermes Desktop (Nous Research), apps/desktop/src/components/ui/button.tsx,
// révision d923a5eb, licence MIT. Copyright (c) 2025 Nous Research.
// Voir THIRD_PARTY_NOTICES.md.
import { cva, type VariantProps } from "class-variance-authority";
import { Loader2 } from "lucide-react";
import { Slot } from "radix-ui";
import type { ComponentProps, ReactNode } from "react";

import { cn } from "../../lib/cn.ts";

// `!` sur le padding et la police : la remise à zéro de styles.css
// (`* { padding: 0 }`, `button { font: inherit }`) est hors couche et
// l'emporterait sinon sur les utilitaires Tailwind.
const buttonVariants = cva(
  "relative inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-md font-ui! font-medium! whitespace-nowrap outline-none transition-[background-color,color,box-shadow] duration-(--dur-1) focus-visible:shadow-(--focus) disabled:cursor-default disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        primary: "bg-accent text-on-accent hover:bg-accent-hover",
        secondary: "border border-line-strong bg-surface text-ink-1 hover:bg-fill-hover",
        quiet: "text-ink-2 hover:bg-fill-hover hover:text-ink-1",
        text: "text-accent underline-offset-3 hover:underline",
        // Plein seulement dans un dialogue de suppression (vient avec Dialog, 1.2b).
        danger: "text-danger hover:bg-danger-tint",
      },
      size: {
        sm: "h-7 px-2.5! text-meta!",
        md: "h-8 px-3! text-ui!",
        lg: "h-10 px-4! text-sm!",
      },
    },
    // Lien d'action : sans boîte, le libellé affleure le texte voisin.
    compoundVariants: [{ variant: "text", class: "px-0!" }],
    defaultVariants: { variant: "secondary", size: "md" },
  },
);

type ButtonProps = Omit<ComponentProps<"button">, "title"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
    /** Travail en cours : libellé invisible mais en place sous l'indicateur (largeur inchangée). */
    loading?: boolean;
  };

function Button({ className, variant, size, asChild = false, loading = false, children, disabled, ...props }: ButtonProps) {
  const Comp = asChild ? Slot.Root : "button";
  return (
    <Comp
      aria-busy={loading || undefined}
      className={cn(buttonVariants({ variant, size }), className)}
      data-size={size ?? "md"}
      data-slot="button"
      data-variant={variant ?? "secondary"}
      disabled={disabled || loading}
      {...props}
    >
      {loading ? (
        <>
          <span aria-hidden className="invisible inline-flex items-center gap-[inherit]">{children}</span>
          <span aria-hidden className="absolute inset-0 grid place-items-center">
            <Loader2 className="animate-spin motion-reduce:animate-none" />
          </span>
        </>
      ) : (
        children
      )}
    </Comp>
  );
}

const iconButtonSizes = { sm: "size-7", md: "size-8" } as const;

type IconButtonProps = Omit<ComponentProps<"button">, "title" | "children" | "aria-label"> & {
  /** Obligatoire : seul nom du bouton pour les lecteurs d'écran, et texte de l'infobulle. */
  "aria-label": string;
  icon: ReactNode;
  size?: keyof typeof iconButtonSizes;
  variant?: "quiet" | "secondary";
};

// Point d'accroche de l'infobulle : la PR 1.2b enveloppera ce rendu dans
// `<Tip label={props["aria-label"]}>` ; jamais de `title` natif.
function IconButton({ className, icon, size = "md", variant = "quiet", ...props }: IconButtonProps) {
  return (
    <button
      className={cn(buttonVariants({ variant, size: null }), iconButtonSizes[size], className)}
      data-size={size}
      data-slot="icon-button"
      type="button"
      {...props}
    >
      {icon}
    </button>
  );
}

export { Button, buttonVariants, IconButton };
