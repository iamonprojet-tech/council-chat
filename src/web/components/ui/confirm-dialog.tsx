// Adapté de Hermes Desktop (Nous Research), apps/desktop/src/components/ui/confirm-dialog.tsx,
// action-status.tsx et apps/desktop/src/components/confirm-host.tsx, révision d923a5eb,
// licence MIT. Copyright (c) 2025 Nous Research. Voir THIRD_PARTY_NOTICES.md.
// L'hôte unique de `confirm()` (lib/confirm.ts) : focus sur l'action
// principale à l'ouverture, Entrée confirme, Échap annule ; pendant l'action,
// le bouton garde sa largeur et montre l'attente, puis « fait » 600 ms, puis
// le dialogue se ferme ; un échec s'écrit dans le dialogue, qui reste ouvert.

import { useEffect, useRef } from "react";
import { useStore } from "zustand";
import { confirmStore, runConfirm, settleConfirm } from "../../lib/confirm.ts";
import { Button } from "./button.tsx";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "./dialog.tsx";

export function ConfirmHost(): React.ReactElement | null {
  const { request, phase, error } = useStore(confirmStore);
  const primary = useRef<HTMLButtonElement>(null);
  // Sans `DialogTrigger`, Radix ne sait pas où rendre le focus : on retient l'élément d'origine.
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (phase !== "done" || !request) return;
    const t = setTimeout(() => settleConfirm(true, request), 600);
    return () => clearTimeout(t);
  }, [phase, request]);
  // Le bouton, désactivé pendant l'attente, a perdu le focus : on le lui rend (Entrée relance).
  useEffect(() => { if (error) primary.current?.focus(); }, [error]);
  if (!request) return null;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) settleConfirm(false, request); }}>
      <DialogContent
        onOpenAutoFocus={(e) => { opener.current = document.activeElement as HTMLElement | null; e.preventDefault(); primary.current?.focus(); }}
        onCloseAutoFocus={(e) => { e.preventDefault(); opener.current?.focus(); }}
      >
        <DialogTitle>{request.title}</DialogTitle>
        {request.description && <DialogDescription>{request.description}</DialogDescription>}
        {error && <p role="alert" className="mt-3! mb-0! text-ui text-danger">{error}</p>}
        <DialogFooter>
          <Button variant="quiet" disabled={phase !== null} onClick={() => settleConfirm(false, request)}>
            {request.cancelLabel ?? "Annuler"}
          </Button>
          <Button
            ref={primary}
            variant={request.destructive ? "destructive" : "primary"}
            loading={phase === "running"}
            onClick={() => void runConfirm(request)}
          >
            {phase === "done" ? request.doneLabel ?? "Fait" : request.confirmLabel ?? "Confirmer"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
