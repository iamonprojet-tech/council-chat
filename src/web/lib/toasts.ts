// Logique de placement et de durée reprise de Hermes Desktop (Nous Research),
// apps/desktop/src/store/notifications.ts, révision d923a5eb, licence MIT.
// Copyright (c) 2025 Nous Research. Voir THIRD_PARTY_NOTICES.md.
// Deux places (SYSTEME v3 §1.5, §5.20) : en bas à droite, l'information et la
// réussite, 4 s, avec « Annuler » quand l'action est réversible ; en haut au
// centre, l'erreur sans contexte visible et l'action requise, jusqu'à ce qu'on
// la ferme. Trois visibles par place, le reste compté (« +2 »). Un toast
// n'incrémente jamais la roue Réglages.

import { createStore } from "zustand/vanilla";

export type ToastTone = "info" | "success" | "error" | "action";

export interface ToastInput {
  tone?: ToastTone;
  text: string;
  /** « Annuler », « Réessayer »… : le toast se ferme une fois l'action finie ; un échec devient une erreur. */
  action?: { label: string; run: () => void | Promise<void> };
}

export interface Toast extends Required<Pick<ToastInput, "tone" | "text">> {
  id: number;
  action?: ToastInput["action"];
  place: "bottom-right" | "top-center";
}

export const TOAST_MS = 4000;
export const toastStore = createStore<{ toasts: Toast[] }>(() => ({ toasts: [] }));
let nextId = 0;
// Temps restant avant expiration, compté seulement hors pause (survol, focus, onglet caché).
const timers = new Map<number, { left: number; started: number; handle?: ReturnType<typeof setTimeout> }>();

function arm(id: number): void {
  const t = timers.get(id);
  if (!t || t.handle) return;
  t.started = Date.now();
  t.handle = setTimeout(() => dismissToast(id), t.left);
}

export const placeOf = (tone: ToastTone): Toast["place"] => (tone === "error" || tone === "action" ? "top-center" : "bottom-right");

export function toast(input: ToastInput): number {
  const tone = input.tone ?? "info";
  const t: Toast = { id: ++nextId, tone, text: input.text, action: input.action, place: placeOf(tone) };
  toastStore.setState((s) => ({ toasts: [...s.toasts, t] }));
  if (t.place === "bottom-right") {
    timers.set(t.id, { left: TOAST_MS, started: 0 });
    arm(t.id);
  }
  return t.id;
}

export function dismissToast(id: number): void {
  clearTimeout(timers.get(id)?.handle);
  timers.delete(id);
  toastStore.setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
}

export function pauseToast(id: number): void {
  const t = timers.get(id);
  if (!t?.handle) return;
  clearTimeout(t.handle);
  t.handle = undefined;
  t.left -= Date.now() - t.started;
}

export const resumeToast = arm;

/** Lance l'action du toast et le garde jusqu'à la fin ; un échec le remplace par une erreur. */
export async function runToastAction(t: Toast): Promise<void> {
  pauseToast(t.id);
  try {
    await t.action?.run();
    dismissToast(t.id);
  } catch (e) {
    dismissToast(t.id);
    toast({ tone: "error", text: e instanceof Error ? e.message : String(e) });
  }
}

/** Les trois plus récents d'une place, et combien d'autres attendent. */
export function visibleToasts(toasts: Toast[], place: Toast["place"]): { shown: Toast[]; more: number } {
  const here = toasts.filter((t) => t.place === place);
  return { shown: here.slice(-3), more: Math.max(0, here.length - 3) };
}
