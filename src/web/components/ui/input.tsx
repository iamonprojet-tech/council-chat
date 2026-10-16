// Adapté de Hermes Desktop (Nous Research), apps/desktop/src/components/ui/input.tsx,
// révision d923a5eb, licence MIT. Copyright (c) 2025 Nous Research.
// Voir THIRD_PARTY_NOTICES.md.
import { type ComponentProps, type ReactElement, useId } from "react";

import { cn } from "../../lib/cn.ts";
import { controlVariants } from "./control.ts";

/** Champ + message d'erreur de 12 px dessous, relié au champ par `aria-describedby`
 *  (après la description que l'appelant aurait déjà donnée). La racine est la
 *  même avec ou sans erreur, et c'est elle que `className` place dans la page. */
export function useControlError(error: string | undefined, describedBy: string | undefined, className: string | undefined) {
  const id = useId();
  return {
    fieldProps: error ? { "aria-invalid": true, "aria-describedby": describedBy ? `${describedBy} ${id}` : id } : {},
    wrap: (field: ReactElement) => (
      <div className={cn("grid gap-1", className)} data-slot="field">
        {field}
        {error && <p className="text-meta text-danger" id={id}>{error}</p>}
      </div>
    ),
  };
}

type InputProps = Omit<ComponentProps<"input">, "size" | "title"> & { error?: string };

export function Input({ className, error, ...props }: InputProps) {
  const { fieldProps, wrap } = useControlError(error, props["aria-describedby"], className);
  return wrap(
    <input
      className={cn(controlVariants({ invalid: Boolean(error) }), "h-8")}
      data-slot="input"
      {...props}
      {...fieldProps}
    />,
  );
}
