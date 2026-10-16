// Rendu des toasts (lib/toasts.ts) : deux places, trois visibles, « +N ».
// Fond surface, rayon 8, ombre de surcouche, pas de bord coloré : une icône de
// ton à gauche (SYSTEME v3 §5.20). Monté une fois, à côté de ConfirmHost.

import { CircleAlert, CircleCheck, Info, X } from "lucide-react";
import { useEffect } from "react";
import { useStore } from "zustand";
import { dismissToast, pauseToast, resumeToast, runToastAction, toastStore, visibleToasts, type Toast } from "../../lib/toasts.ts";
import { cn } from "../../lib/cn.ts";
import { Button, IconButton } from "./button.tsx";

const ICON = { info: Info, success: CircleCheck, error: CircleAlert, action: CircleAlert } as const;
const TONE = { info: "text-ink-3", success: "text-ok", error: "text-danger", action: "text-accent" } as const;

function Place({ toasts, place }: { toasts: Toast[]; place: Toast["place"] }): React.ReactElement {
  const { shown, more } = visibleToasts(toasts, place);
  const urgent = place === "top-center";
  return (
    <div
      role={urgent ? "alert" : "status"}
      aria-live={urgent ? "assertive" : "polite"}
      className={cn(
        "pointer-events-none fixed z-(--z-toast) flex flex-col gap-2",
        urgent
          ? "inset-x-4 top-15 items-center"
          // Jamais sur la zone de saisie : l'écran qui l'affiche publie la hauteur
          // qu'elle occupe en bas (`--v3-saisie-h`) ; les toasts se posent au-dessus.
          : "inset-x-4 bottom-[calc(var(--v3-saisie-h,0px)+16px)] items-end",
      )}
    >
      {more > 0 && <span className="pointer-events-auto text-meta text-ink-3">+{more}</span>}
      {shown.map((t) => {
        const Icon = ICON[t.tone];
        return (
          <div
            key={t.id}
            data-slot="toast"
            onBlur={() => resumeToast(t.id, "focus")}
            onFocus={() => pauseToast(t.id, "focus")}
            onMouseEnter={() => pauseToast(t.id, "survol")}
            onMouseLeave={() => resumeToast(t.id, "survol")}
            className="pointer-events-auto flex max-w-[min(440px,100%)] items-center gap-2 rounded-lg bg-surface py-1! pr-1! pl-3! font-ui text-ui text-ink-1 shadow-(--shadow-overlay) animate-[v3-pop-in_var(--dur-3)_var(--ease-out)]">
            <Icon aria-hidden="true" className={cn("size-4 shrink-0", TONE[t.tone])} />
            <span className="min-w-0 [overflow-wrap:anywhere]">{t.text}</span>
            {t.action && (
              <Button className="ml-1!" size="sm" variant="text" onClick={() => void runToastAction(t)}>
                {t.action.label}
              </Button>
            )}
            <IconButton aria-label="Fermer" icon={<X />} size="sm" onClick={() => dismissToast(t.id)} />
          </div>
        );
      })}
    </div>
  );
}

export function Toaster(): React.ReactElement {
  const { toasts } = useStore(toastStore);
  // Onglet caché : les toasts attendent d'avoir été vus.
  useEffect(() => {
    const onVisibility = () => {
      for (const t of toastStore.getState().toasts) (document.hidden ? pauseToast : resumeToast)(t.id, "cache");
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);
  return (
    <>
      <Place toasts={toasts} place="bottom-right" />
      <Place toasts={toasts} place="top-center" />
    </>
  );
}
