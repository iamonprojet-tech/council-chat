// Adapté de Hermes Desktop (Nous Research), apps/desktop/src/components/ui/error-state.tsx,
// révision d923a5eb, licence MIT. Copyright (c) 2025 Nous Research.
// Voir THIRD_PARTY_NOTICES.md.
import { CircleAlert } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../../lib/cn.ts";

interface ErrorStateProps {
  /** La cause, en une phrase : « Codex ne répond pas. » */
  title: string;
  /** Ce que l'on peut faire, ou ce qui est conservé. */
  description?: string;
  /** Détails techniques, repliés. */
  details?: string;
  /** 2 à 4 actions de reprise (« Réessayer », « Choisir une autre IA »). */
  children?: ReactNode;
  className?: string;
}

/** Erreur dans sa zone : icône rouge sans pastille, cause, actions de reprise,
 *  détails repliables (SYSTEME v3 §1.5, §5.22). */
export function ErrorState({ title, description, details, children, className }: ErrorStateProps) {
  return (
    <div className={cn("grid min-h-48 place-items-center p-6! text-center", className)} data-slot="error-state" role="alert">
      <div className="grid justify-items-center gap-1">
        <CircleAlert aria-hidden className="mb-1! size-5 text-danger" />
        <p className="text-ui font-medium text-ink-1">{title}</p>
        {description && <p className="max-w-[48ch] text-meta text-ink-3">{description}</p>}
        {children && <div className="mt-3! flex flex-wrap justify-center gap-2">{children}</div>}
        {details && (
          <details className="mt-3! max-w-[60ch] text-left text-meta text-ink-3">
            <summary className="cursor-pointer rounded-sm text-center outline-none focus-visible:shadow-(--focus)">Détails</summary>
            <pre className="mt-2! overflow-auto rounded-md bg-surface-sunk p-2! font-mono whitespace-pre-wrap">{details}</pre>
          </details>
        )}
      </div>
    </div>
  );
}
