// Spec 008 — projection cockpit des événements `cli.*` (timeline d'outils, jauge, état).
//
// Réducteur pur, sans React : App.tsx l'applique sur l'état d'exécution du
// panneau Ordres de travail ; les tests le couvrent sans rendu.

import type { CliRunState, ServerEvent } from "./types.ts";

export type CliEvent = Extract<ServerEvent, { type: "cli.hook" | "cli.context" | "cli.state" }>;

export interface CliHookEntry {
  seq: number;
  ts: string;
  event: string;
  toolName?: string;
  toolUseId?: string;
  decision?: "allow" | "deny";
  reason?: string;
}

export interface CliContextView {
  usedTokens: number;
  windowSize: number;
  usedPct: number;
  costUsd: number | null;
}

export interface CliRunView {
  hooks: CliHookEntry[];
  context: CliContextView | null;
  state: CliRunState | null;
  sessionId: string | null;
  deniedCount: number;
}

/** Au-delà, les plus anciennes lignes sortent de la timeline affichée (le serveur garde 2 000). */
export const MAX_TIMELINE_ENTRIES = 300;

export function emptyCliRunView(): CliRunView {
  return { hooks: [], context: null, state: null, sessionId: null, deniedCount: 0 };
}

export function isCliEvent(e: ServerEvent): e is CliEvent {
  return e.type === "cli.hook" || e.type === "cli.context" || e.type === "cli.state";
}

/** Applique un événement `cli.*` ; retourne toujours une nouvelle vue (immutabilité React). */
export function applyCliEvent(view: CliRunView | undefined, e: CliEvent): CliRunView {
  const base = view ?? emptyCliRunView();
  switch (e.type) {
    case "cli.hook": {
      const entry: CliHookEntry = { seq: e.seq, ts: e.ts, event: e.event };
      if (e.toolName) entry.toolName = e.toolName;
      if (e.toolUseId) entry.toolUseId = e.toolUseId;
      if (e.decision) entry.decision = e.decision;
      if (e.reason) entry.reason = e.reason;
      // Ordre par seq même si le réseau réordonne ; doublon (reconnexion) ignoré.
      if (base.hooks.some((h) => h.seq === e.seq)) return base;
      const hooks = [...base.hooks, entry].sort((a, b) => a.seq - b.seq);
      if (hooks.length > MAX_TIMELINE_ENTRIES) hooks.splice(0, hooks.length - MAX_TIMELINE_ENTRIES);
      return { ...base, hooks, deniedCount: base.deniedCount + (e.decision === "deny" ? 1 : 0) };
    }
    case "cli.context":
      return {
        ...base,
        context: { usedTokens: e.usedTokens, windowSize: e.windowSize, usedPct: e.usedPct, costUsd: e.costUsd },
      };
    case "cli.state":
      return { ...base, state: e.state, sessionId: e.sessionId ?? base.sessionId };
    default:
      return base;
  }
}

const STATE_LABELS: Record<CliRunState, string> = {
  started: "démarré",
  working: "travaille",
  waiting_permission: "attend une permission",
  waiting_human: "attend Bibi",
  compacting: "compacte le contexte",
  stopped: "a terminé son tour",
  ended: "terminé",
};

export function stateLabel(state: CliRunState | null): string {
  return state ? STATE_LABELS[state] : "hooks en attente";
}

export function isWaitingState(state: CliRunState | null): boolean {
  return state === "waiting_permission" || state === "waiting_human";
}

function kilo(n: number): string {
  return `${Math.round(n / 1000)}k`;
}

/** « 42k / 200k (21 %) » ; fenêtre inconnue → seulement les jetons ; rien → « contexte inconnu ». */
export function formatContextGauge(ctx: CliContextView | null): string {
  if (!ctx) return "contexte inconnu";
  if (ctx.windowSize <= 0) return ctx.usedTokens > 0 ? `${kilo(ctx.usedTokens)} jetons` : "contexte inconnu";
  return `${kilo(ctx.usedTokens)} / ${kilo(ctx.windowSize)} (${Math.round(ctx.usedPct)} %)`;
}

export function formatCost(costUsd: number | null | undefined): string {
  if (costUsd === null || costUsd === undefined || !Number.isFinite(costUsd)) return "coût n/a";
  return `$${costUsd.toFixed(costUsd < 0.1 ? 4 : 3)}`;
}

/** Couleur de la jauge : < 70 % ok, < 90 % warn, sinon over. */
export function gaugeTone(usedPct: number): "ok" | "warn" | "over" {
  if (usedPct >= 90) return "over";
  if (usedPct >= 70) return "warn";
  return "ok";
}

/** Libellé d'une ligne de timeline : « → Read » (PreToolUse), « ← Read » (PostToolUse), sinon l'événement. */
export function timelineLabel(entry: CliHookEntry): string {
  if (entry.event === "PreToolUse") return `→ ${entry.toolName ?? "outil"}`;
  if (entry.event === "PostToolUse") return `← ${entry.toolName ?? "outil"}`;
  return entry.event;
}
