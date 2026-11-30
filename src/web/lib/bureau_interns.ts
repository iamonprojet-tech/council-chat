// Bureau v3 (PR 12) : stagiaires. Une sous-tâche réellement ouverte (outil `Task`, nommé `Agent` dans
// les versions récentes de Claude Code, repérée par son `toolUseId`) = un petit assistant de la couleur
// de son IA, à un poste libre, du `PreToolUse` jusqu'au `PostToolUse` du même identifiant, ou jusqu'à
// la fin ou l'arrêt du run. Rien d'autre n'en fait apparaître : ni refus, ni IA inconnue, ni âge.

import { lookFor } from "./pixel_avatars.ts";
import type { ServerEvent } from "./types.ts";

const TASK_TOOLS = new Set(["Task", "Agent"]);

/** `key` : run et identifiant de l'outil ; `agent` : clé de l'IA (personnage, sinon connecteur) ; `at` : ouverture (ms) ; `parent` : run agentique piloté. */
export interface Intern { key: string; agent: string; at: number; parent?: string; /** Assistant (bot) qui répond : son nom s'affiche à la place de « travaille ». */ name?: string; /** Lancé en arrière-plan : survit à la fin de la réponse de son IA. */ bg?: true }
export type Interns = Readonly<Record<string, Intern>>;

const keyOf = (runId: string, toolUseId: string): string => `${runId}\n${toolUseId}`;

/** Applique un événement temps réel (ou relu de l'instantané, à sa date d'origine). */
export function reduceInterns(s: Interns, e: ServerEvent | { type: "bureau.reset" }, now: number): Interns {
  if (e.type === "bureau.reset") return {};
  // Formes non vérifiées par la socket ni par l'instantané : seules des chaînes font une clé.
  if (e.type === "cli.hook" && typeof e.runId === "string" && typeof e.agent === "string" && e.agent && typeof e.toolUseId === "string" && e.toolUseId) {
    const key = keyOf(e.runId, e.toolUseId);
    if (e.event === "PreToolUse" && e.decision !== "deny" && TASK_TOOLS.has(e.toolName ?? "")) {
      return s[key] ? s : { ...s, [key]: { key, agent: lookFor(e.agent) ?? e.agent, at: now, ...(typeof e.parentRunId === "string" ? { parent: e.parentRunId } : {}) } };
    }
    // Lancé en arrière-plan (`background`) : l'outil est fini mais le sous-agent travaille encore, jusqu'à `SubagentStop`.
    if (e.event === "PostToolUse" && e.background === true && s[key]) return s[key].bg ? s : { ...s, [key]: { ...s[key], bg: true } };
    if ((e.event === "PostToolUse" || e.event === "PostToolUseFailure") && s[key]) {
      const { [key]: _done, ...rest } = s;
      return rest;
    }
  }
  if (e.type === "cli.hook" && e.event === "SubagentStop" && typeof e.runId === "string") {
    // Le plus ancien stagiaire du run s'en va (l'événement ne dit pas lequel) : le compte reste juste.
    const first = Object.values(s).filter((i) => i.key.startsWith(keyOf(e.runId, ""))).sort((a, b) => a.at - b.at || (a.key < b.key ? -1 : 1))[0];
    if (!first) return s;
    const { [first.key]: _gone, ...rest } = s;
    return rest;
  }
  if (e.type === "cli.state" && typeof e.runId === "string" && (e.state === "ended" || e.state === "stopped")) {
    const rest = Object.fromEntries(Object.entries(s).filter(([key, i]) => !key.startsWith(keyOf(e.runId, "")) || (i.bg === true && e.state === "stopped")));
    return Object.keys(rest).length === Object.keys(s).length ? s : rest;
  }
  return s;
}

/** Ce qu'un événement ferme : une sous-tâche (`run\nid`) ou tout un run (`run\n`), sinon `null`. */
export function internEnds(e: ServerEvent): string | null {
  if (e.type === "cli.hook" && typeof e.runId === "string" && typeof e.toolUseId === "string" && e.toolUseId && ((e.event === "PostToolUse" && e.background !== true) || e.event === "PostToolUseFailure")) return keyOf(e.runId, e.toolUseId);
  return e.type === "cli.state" && typeof e.runId === "string" && (e.state === "ended" || e.state === "stopped") ? keyOf(e.runId, "") : null;
}

/** Nombre de sous-tâches ouvertes par IA. */
export function subtasks(s: Interns): Map<string, number> {
  const n = new Map<string, number>();
  for (const i of Object.values(s)) if (!i.name) n.set(i.agent, (n.get(i.agent) ?? 0) + 1);
  return n;
}

/**
 * Un poste libre par stagiaire, les plus anciens d'abord ; chacun garde son poste tant qu'il reste libre.
 * Plafond = postes libres : les autres sont comptés dans `more` (« +n »).
 */
export function seatInterns(list: Intern[], free: number[], prev: ReadonlyMap<string, number>): { seats: Map<string, number>; more: number } {
  const order = [...list].sort((a, b) => a.at - b.at || (a.key < b.key ? -1 : 1));
  const left = new Set(free);
  const seats = new Map<string, number>();
  for (const i of order) {
    const d = prev.get(i.key);
    if (d !== undefined && left.has(d)) { seats.set(i.key, d); left.delete(d); }
  }
  let more = 0;
  for (const i of order) {
    if (seats.has(i.key)) continue;
    const d = free.find((x) => left.has(x));
    if (d === undefined) more++;
    else { seats.set(i.key, d); left.delete(d); }
  }
  return { seats: new Map(order.flatMap((i) => (seats.has(i.key) ? [[i.key, seats.get(i.key) as number] as const] : []))), more };
}
