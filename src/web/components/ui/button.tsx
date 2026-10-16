// Adapté de Hermes Desktop (Nous Research), apps/desktop/src/components/ui/button.tsx,
// révision d923a5eb, licence MIT. Copyright (c) 2025 Nous Research.
// Voir THIRD_PARTY_NOTICES.md.
import { cva, type VariantProps } from "class-variance-authority";
import { Loader2 } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import { cn } from "../../lib/cn.ts";
import { Tip } from "./tooltip.tsx";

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
        danger: "text-danger hover:bg-danger-tint",
        // Plein : seulement l'action principale d'un dialogue de suppression.
        destructive: "bg-danger text-on-accent hover:bg-danger/90",
      },
      size: {
        sm: "h-7 px-2.5! text-meta! pointer-coarse:h-11",
        md: "h-8 px-3! text-ui! pointer-coarse:h-11",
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
    /** Travail en cours : libellé transparent mais en place sous l'indicateur (largeur et nom gardés). */
    loading?: boolean;
  };

function Button({ className, variant, size, loading = false, children, disabled, type = "button", ...props }: ButtonProps) {
  return (
    <button
      aria-busy={loading || undefined}
      className={cn(buttonVariants({ variant, size }), className)}
      data-size={size ?? "md"}
      data-slot="button"
      data-variant={variant ?? "secondary"}
      disabled={disabled || loading}
      type={type}
      {...props}
    >
      {loading ? (
        <>
          <span className="inline-flex items-center gap-[inherit] opacity-0">{children}</span>
          <span aria-hidden className="absolute inset-0 grid place-items-center">
            <Loader2 className="animate-spin motion-reduce:animate-none" />
          </span>
        </>
      ) : (
        children
      )}
    </button>
  );
}

// Au doigt (écran tactile), la cible fait 44 px quelle que soit la taille : réglé ici, jamais à l'appel.
const iconButtonSizes = { sm: "size-7 pointer-coarse:size-11", md: "size-8 pointer-coarse:size-11" } as const;

type IconButtonProps = Omit<ComponentProps<"button">, "title" | "children" | "aria-label"> & {
  /** Obligatoire : seul nom du bouton pour les lecteurs d'écran, et texte de l'infobulle. */
  "aria-label": string;
  icon: ReactNode;
  size?: keyof typeof iconButtonSizes;
  variant?: "quiet" | "secondary";
};

// L'infobulle redit le nom du bouton (SYSTEME v3 §5.2) ; jamais de `title` natif.
function IconButton({ className, icon, size = "md", variant = "quiet", ...props }: IconButtonProps) {
  return (
    <Tip label={props["aria-label"]}>
      <button
        className={cn(buttonVariants({ variant, size: null }), iconButtonSizes[size], className)}
        data-size={size}
        data-slot="icon-button"
        type="button"
        {...props}
      >
        {icon}
      </button>
    </Tip>
  );
}

export { Button, buttonVariants, IconButton };
