// Carte de décision v3 (SYSTEME v3 §5.12), logique pure : ligne repliée, « Annuler » seulement si l'effet
// n'est pas parti (`cancellable`, contrat #286), touches `Entrée` et `1` `2` `3`.

import type { InboxKind } from "./a_valider.ts";

export type Verdict = "approved" | "denied" | "answered";

const VERB: Record<Verdict, string> = { approved: "Approuvé", denied: "Refusé", answered: "Répondu" };

/** « 16 h 20 », heure locale réelle. */
export const hourLabel = (at: Date): string => `${at.getHours()} h ${String(at.getMinutes()).padStart(2, "0")}`;

/** Ligne de la carte repliée : « Approuvé à 16 h 20 ». */
export const decidedLine = (verdict: Verdict, at: Date): string => `${VERB[verdict]} à ${hourLabel(at)}`;

/** Route d'arrêt existante qui vaut « Annuler » pour ce type (contrat #286). */
const STOP: Partial<Record<InboxKind, (ref: string) => string>> = {
  agentic_run: (ref) => `/api/agentic/runs/${ref}/stop`,
  engine_plan: (ref) => `/api/engine/runs/${ref}/stop`,
  workflow: (ref) => `/api/workflows/${ref}/cancel`,
};

/** « Annuler » : accord donné et `cancellable: true` dans la réponse (aucun effet parti) ; sinon rien. */
export function undoRoute(kind: InboxKind, ref: string, verdict: Verdict, body: unknown): string | null {
  const stop = STOP[kind];
  if (verdict !== "approved" || !stop) return null;
  const b = body as { cancellable?: unknown } | null;
  return b !== null && typeof b === "object" && b.cancellable === true ? stop(encodeURIComponent(ref)) : null;
}

/** Après « Annuler » (`stop_report.ts`) : arrêté si confirmé, sinon arrêt demandé (202) ou refusé. */
export function stopLine(line: string, status: number, body: unknown, at: Date): string {
  const b = body as { confirmed?: unknown; error?: unknown } | null;
  if (status === 200 && b?.confirmed === true) return `Approuvé puis arrêté à ${hourLabel(at)}`;
  if (status === 200 || status === 202) return `${line} · arrêt demandé à ${hourLabel(at)}`;
  return `${line} · arrêt refusé${typeof b?.error === "string" ? ` : ${b.error}` : ""}`;
}

export const UNDO_MS = 5_000; // « Annuler » offert 5 s (SYSTEME v3 §1.2)

export type CardKey = { kind: "primary" } | { kind: "option"; index: number } | null;
/** `Entrée` : action principale, hors bouton, lien et champ (où il faut `⌘`/`Ctrl`) ; `1` `2` `3` : réponse proposée, hors saisie. */
export function cardKey(key: string, target: string, mod: boolean, options: number): CardKey {
  const typing = target === "TEXTAREA" || target === "INPUT";
  if (key === "Enter") {
    if (typing) return mod ? { kind: "primary" } : null;
    return target === "BUTTON" || target === "A" || mod ? null : { kind: "primary" };
  }
  if (typing || mod || !/^[1-3]$/.test(key)) return null;
  const index = Number(key) - 1;
  return index < options ? { kind: "option", index } : null;
}

/** Heures du serveur « 02:42 » → « 2 h 42 » (lexique v3). */
export const hourText = (s: string): string => s.replace(/\b(\d{1,2}):(\d{2})\b/g, (_, h: string, m: string) => `${Number(h)} h ${m}`);

/** Contexte de la carte, sans machinerie (lexique v3 §1.8) : « Tâche autonome · par Claude, il y a 5 min ». */
const KIND_V3: Record<InboxKind, string> = {
  question: "Question", agentic_run: "Tâche autonome", engine_plan: "Travail de projet", workflow: "Procédure", approval: "Approbation", broker: "Action externe", mission: "Projet confié",
};
export const cardMeta = (kind: InboxKind, by: string | null, age: string): string => `${KIND_V3[kind]} · ${by ? `par ${by}, ` : ""}${age}`;
