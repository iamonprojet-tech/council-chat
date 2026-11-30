// Bureau v3 : actions en cours, gardées EN MÉMOIRE du processus (rien en base) pour qu'un
// Bureau ouvert après le début d'un outil, ou rouvert après une coupure, montre tout de suite
// ce que chaque IA fait (spec 023 §C.3). Ce sont les événements déjà diffusés tels quels
// (objet court déjà filtré, D5 : jamais d'argument brut) ; relus par `GET /api/bureau/actions`.
import type { ServerEvent } from "./protocol.ts";

/** Au plus autant d'actions gardées : la plus ancienne part d'abord. */
const MAX_ACTIONS = 200;
/** Comme côté client (`ACTION_STALE_MS`) : sans nouvelles depuis 2 min, l'action n'est plus rendue. */
const STALE_MS = 120_000;

/** États montrés par le client (`STATE_VERB` de `bureau_live.ts`) ; les autres n'effacent qu'un état. */
const SHOWN_STATES = new Set(["waiting_permission", "waiting_human", "compacting", "stopped"]);

// Une action par run, comme le réducteur du client. Ordre d'insertion = ordre d'arrivée : le client les rejoue ainsi.
const open = new Map<string, { e: ServerEvent; at: number }>();

/**
 * Sous-tâches ouvertes (outil `Task`, nommé `Agent` dans les versions récentes de Claude Code) : un stagiaire
 * chacune, du début à la fin de l'outil ou du run, sans péremption ni pause (PR 12). Gardées à part : les
 * outils des sous-agents, qui passent par le même run, ne les remplacent pas.
 */
const TASK_TOOLS = new Set(["Task", "Agent"]);
const MAX_TASKS = 50;
const tasks = new Map<string, { e: ServerEvent; at: number; bg?: boolean }>();

function put(key: string, e: ServerEvent, now: number): void {
  open.delete(key);
  open.set(key, { e, at: now });
  if (open.size > MAX_ACTIONS) open.delete(open.keys().next().value as string);
}

/** Note un événement diffusé : début d'outil ou état d'un run gardé, fin d'outil ou de run retirée. */
export function noteBureauAction(e: ServerEvent, now = Date.now()): void {
  if (e.type === "cli.hook" && e.agent && e.toolUseId) {
    const key = `${e.runId}\n${e.toolUseId}`;
    if (e.event === "PreToolUse" && e.decision !== "deny" && TASK_TOOLS.has(e.toolName ?? "")) {
      if (!tasks.has(key)) tasks.set(key, { e, at: now });
      if (tasks.size > MAX_TASKS) tasks.delete(tasks.keys().next().value as string);
    } else if (e.event === "PostToolUse" && e.background) { const t = tasks.get(key); if (t) t.bg = true; }
    else if (e.event === "PostToolUse" || e.event === "PostToolUseFailure") tasks.delete(key);
  } else if (e.type === "cli.hook" && e.event === "SubagentStop") {
    // shortcut: le plus ancien du run s'en va (l'événement ne dit pas lequel) ; le compte reste juste. À préciser si les stagiaires portent un jour un nom.
    for (const [key, { e: x }] of tasks) if ((x as { runId: string }).runId === e.runId) { tasks.delete(key); break; }
  } else if (e.type === "cli.state" && (e.state === "ended" || e.state === "stopped")) {
    // « stopped » = l'IA a fini sa réponse ; ses sous-agents en arrière-plan travaillent encore jusqu'à la fin du run.
    for (const [key, { e: x, bg }] of tasks) if ((x as { runId: string }).runId === e.runId && !(bg && e.state === "stopped")) tasks.delete(key);
  }
  if (e.type === "cli.hook" && e.agent) {
    const kept = open.get(`cli:${e.runId}`)?.e;
    if (e.event === "PreToolUse" || e.decision === "deny") put(`cli:${e.runId}`, e, now);
    // Outils en parallèle : seule la fin de l'outil gardé le retire.
    else if ((e.event === "PostToolUse" || e.event === "PostToolUseFailure") && kept?.type === "cli.hook" && kept.toolUseId === e.toolUseId) open.delete(`cli:${e.runId}`);
  } else if (e.type === "cli.state" && e.agent) {
    if (SHOWN_STATES.has(e.state)) put(`cli:${e.runId}`, e, now);
    else if (e.state === "ended" || open.get(`cli:${e.runId}`)?.e.type === "cli.state") open.delete(`cli:${e.runId}`);
  } else if (e.type === "agentic.tool") {
    if (e.phase === "start") put(`agentic:${e.runId}`, e, now);
    else open.delete(`agentic:${e.runId}`);
  } else if (e.type === "cooldown" || (e.type === "quota.update" && e.provider.windows.some((w) => w.used_pct >= 100))) {
    // Pause du fournisseur : le client efface toutes les actions de l'IA.
    const id = e.type === "cooldown" ? e.connectorId : e.provider.id;
    for (const [key, { e: x }] of open) if (x.type === "agentic.tool" ? x.agentIds.includes(id) : (x as { agent?: string }).agent === id) open.delete(key);
  }
}

/** Actions en cours avec leur âge (ms), de la plus ancienne à la plus récente ; les périmées sont oubliées. */
export function bureauActions(now = Date.now()): Array<{ event: ServerEvent; ageMs: number }> {
  for (const [key, { at }] of open) if (now - at > STALE_MS) open.delete(key);
  return [...open.values()].map(({ e, at }) => ({ event: e, ageMs: now - at }));
}

/** Sous-tâches ouvertes avec leur âge (ms), de la plus ancienne à la plus récente. */
export const bureauTasks = (now = Date.now()): Array<{ event: ServerEvent; ageMs: number; bg?: true }> => [...tasks.values()].map(({ e, at, bg }) => ({ event: e, ageMs: now - at, ...(bg ? { bg: true as const } : {}) }));
