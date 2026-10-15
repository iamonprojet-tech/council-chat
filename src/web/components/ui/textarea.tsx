// Adapté de Hermes Desktop (Nous Research), apps/desktop/src/components/ui/textarea.tsx,
// révision d923a5eb, licence MIT. Copyright (c) 2025 Nous Research.
// Voir THIRD_PARTY_NOTICES.md.
import type { ComponentProps } from "react";

import { cn } from "../../lib/cn.ts";
import { controlVariants } from "./control.ts";
import { useControlError } from "./input.tsx";

type TextareaProps = Omit<ComponentProps<"textarea">, "title"> & { error?: string };

export function Textarea({ className, error, ...props }: TextareaProps) {
  const { fieldProps, wrap } = useControlError(error, props["aria-describedby"], className);
  return wrap(
    <textarea
      className={cn(controlVariants({ invalid: Boolean(error) }), "min-h-16 py-2!")}
      data-slot="textarea"
      {...props}
      {...fieldProps}
    />,
  );
}
