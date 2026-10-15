// « Je le fais moi-même » : logique pure. POST /api/takeovers retire la demande
// de la file de l'IA ; la liste « Pris en charge par vous » vient de
// GET /api/takeovers?status=taken, « C'est fait » de POST /api/takeovers/:id/done.

import { formatAge } from "./my_day.ts";

export interface Takeover {
  id: string;
  item_key: string;
  kind: string;
  title: string;
  taken_at: string;
}

export const TAKE_CONFIRM = "boby ne fera pas cette action. Vous la ferez vous-même.";

// Types que le serveur sait retirer de la file ; questions, Telegram et courtier : 422.
const KINDS: ReadonlySet<string> = new Set(["agentic_run", "workflow", "engine_plan"]);

export function canTakeOver(kind: string): boolean {
  return KINDS.has(kind);
}

/**
 * Confirmation affichée, envoyée avec la prise en charge : le serveur refuse (409) si la demande
 * a changé depuis (nouvelle pause). "" : aucune (proposition) ; `undefined` : rien d'affiché à lier.
 */
export function shownConfirmId(
  d: { kind: string; run?: { confirm_id: string | null }; wf?: { status: string; checkpoint: { confirm_id: string } | null } } | null,
  version: string | undefined,
): string | undefined {
  if (d === null) return version;
  if (d.run) return d.run.confirm_id ?? "";
  if (d.wf) return d.wf.checkpoint ? d.wf.checkpoint.confirm_id : d.wf.status === "paused" ? undefined : "";
  return undefined;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): v is string => typeof v === "string" && v.length > 0;

/** Liste de GET /api/takeovers, validée ; `null` si la réponse est inexploitable. Un élément mal formé est écarté. */
export function parseTakeovers(j: unknown): Takeover[] | null {
  if (!isObj(j) || j.ok !== true || !Array.isArray(j.takeovers)) return null;
  return j.takeovers.filter(isObj)
    .filter((t) => str(t.id) && str(t.item_key) && str(t.kind) && typeof t.title === "string" && str(t.taken_at))
    .map((t) => ({ id: t.id as string, item_key: t.item_key as string, kind: t.kind as string, title: t.title as string, taken_at: t.taken_at as string }));
}

const KIND_LABEL: Record<string, string> = { agentic_run: "Run agentique", workflow: "Workflow", engine_plan: "Mission" };

/** « Mission, pris en charge il y a 5 min » ; type inconnu : le moment seul. */
export function takenLine(t: Takeover, now: Date): string {
  const when = `pris en charge ${formatAge(t.taken_at, now)}`.trim();
  const kind = KIND_LABEL[t.kind];
  return kind ? `${kind}, ${when}` : when.charAt(0).toUpperCase() + when.slice(1);
}
