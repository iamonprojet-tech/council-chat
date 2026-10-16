// Adapté de Hermes Desktop (Nous Research), apps/desktop/src/store/confirm.ts,
// révision d923a5eb, licence MIT. Copyright (c) 2025 Nous Research.
// Voir THIRD_PARTY_NOTICES.md. nanostores remplacé par zustand.
// `confirm()` : la réponse d'un dialogue de confirmation, en ligne
// (`if (!(await confirm({...}))) return`), sans monter de composant ; un seul
// hôte (ConfirmHost) l'affiche. Avec `onConfirm`, le dialogue montre l'attente,
// puis « fait », puis se ferme (SYSTEME v3 §5.17).

import { createStore } from "zustand/vanilla";

export interface ConfirmRequest {
  title: string;
  /** Cite l'objet : « La relance à M. Lefèvre partira tout de suite. » */
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  doneLabel?: string;
  destructive?: boolean;
  onConfirm?: () => Promise<void>;
}

export interface PendingConfirm extends ConfirmRequest {
  id: number;
  resolve: (confirmed: boolean) => void;
}

export interface ConfirmState {
  request: PendingConfirm | null;
  phase: "running" | "done" | null;
  /** Échec de `onConfirm`, montré dans le dialogue, qui reste ouvert. */
  error: string | null;
}

export const confirmStore = createStore<ConfirmState>(() => ({ request: null, phase: null, error: null }));
let nextId = 0;

export function confirm(request: ConfirmRequest): Promise<boolean> {
  // Une action déjà lancée garde son dialogue jusqu'au bout.
  if (confirmStore.getState().phase) return Promise.resolve(false);
  // Une seule question à la fois : la nouvelle remplace celle restée sans réponse.
  settleConfirm(false);
  return new Promise<boolean>((resolve) => {
    confirmStore.setState({ request: { ...request, id: ++nextId, resolve }, phase: null, error: null });
  });
}

/** Lance l'action de la demande affichée (pas d'une autre arrivée entre-temps). */
export async function runConfirm(pending: PendingConfirm): Promise<void> {
  const state = confirmStore.getState();
  if (state.request !== pending || state.phase) return;
  if (!pending.onConfirm) {
    settleConfirm(true, pending);
    return;
  }
  confirmStore.setState({ phase: "running", error: null });
  try {
    await pending.onConfirm();
    confirmStore.setState({ phase: "done" });
  } catch (e) {
    confirmStore.setState({ phase: null, error: e instanceof Error ? e.message : String(e) });
  }
}

/** Répond à la demande ouverte, s'il y en a une. Sans effet pendant l'action, ni
 *  pour la fermer pendant les 600 ms de « fait ». */
export function settleConfirm(confirmed: boolean, expected?: PendingConfirm): void {
  const { request, phase } = confirmStore.getState();
  if (!request || phase === "running" || (phase === "done" && !confirmed) || (expected && request !== expected)) return;
  confirmStore.setState({ request: null, phase: null, error: null });
  request.resolve(confirmed);
}
