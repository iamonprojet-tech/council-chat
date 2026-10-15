// Adapté de Hermes Desktop (Nous Research), apps/desktop/src/components/ui/input.tsx,
// révision d923a5eb, licence MIT. Copyright (c) 2025 Nous Research.
// Voir THIRD_PARTY_NOTICES.md.
import { type ComponentProps, type ReactElement, useId } from "react";

import { cn } from "../../lib/cn.ts";
import { controlVariants } from "./control.ts";

/** Champ + message d'erreur de 12 px dessous, relié au champ par `aria-describedby`
 *  (après la description que l'appelant aurait déjà donnée). */
export function useControlError(error: string | undefined, describedBy: string | undefined) {
  const id = useId();
  return {
    fieldProps: error ? { "aria-invalid": true, "aria-describedby": describedBy ? `${describedBy} ${id}` : id } : {},
    wrap: (field: ReactElement) =>
      error ? (
        <div className="grid gap-1">
          {field}
          <p className="text-meta text-danger" id={id}>{error}</p>
        </div>
      ) : (
        field
      ),
  };
}

type InputProps = Omit<ComponentProps<"input">, "size" | "title"> & { error?: string };

export function Input({ className, error, ...props }: InputProps) {
  const { fieldProps, wrap } = useControlError(error, props["aria-describedby"]);
  return wrap(
    <input
      className={cn(controlVariants({ invalid: Boolean(error) }), "h-8", className)}
      data-slot="input"
      {...props}
      {...fieldProps}
    />,
  );
}
