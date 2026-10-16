// Adapté de Hermes Desktop (Nous Research), apps/desktop/src/components/ui/empty-state.tsx,
// révision d923a5eb, licence MIT. Copyright (c) 2025 Nous Research.
// Voir THIRD_PARTY_NOTICES.md.
import type { ReactNode } from "react";

import { cn } from "../../lib/cn.ts";

interface EmptyStateProps {
  /** « Rien à valider. » */
  title: string;
  /** Une phrase qui enseigne : « Les demandes des IA arrivent ici. » */
  description?: string;
  /** Icône lucide facultative (20 px, encre 3). */
  icon?: ReactNode;
  /** Une action (bouton secondaire) ou des modèles prêts. */
  children?: ReactNode;
  className?: string;
}

/** État vide centré dans sa zone : titre, phrase, action (SYSTEME v3 §1.6, §5.21). */
export function EmptyState({ title, description, icon, children, className }: EmptyStateProps) {
  return (
    <div className={cn("grid min-h-48 place-items-center p-6! text-center", className)} data-slot="empty-state">
      <div className="grid justify-items-center gap-1">
        {icon && <span className="mb-1! text-ink-3 [&_svg]:size-5">{icon}</span>}
        <p className="text-ui font-medium text-ink-1">{title}</p>
        {description && <p className="max-w-[48ch] text-meta text-ink-3">{description}</p>}
        {children && <div className="mt-3! flex flex-wrap justify-center gap-2">{children}</div>}
      </div>
    </div>
  );
}
