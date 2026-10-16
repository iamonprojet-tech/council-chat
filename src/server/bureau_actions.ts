// Bureau v3 : actions en cours, gardées EN MÉMOIRE du processus (rien en base) pour qu'un
// Bureau ouvert après le début d'un outil, ou rouvert après une coupure, montre tout de suite
// ce que chaque IA fait (spec 023 §C.3). Ce sont les événements déjà diffusés tels quels
// (objet court déjà filtré, D5 : jamais d'argument brut) ; relus par `GET /api/bureau/actions`.
import type { ServerEvent } from "./protocol.ts";

/** Au plus autant d'actions gardées : la plus ancienne part d'abord. */
const MAX_ACTIONS = 200;
/** Comme côté client (`ACTION_STALE_MS`) : sans nouvelles depuis 2 min, l'action n'est plus rendue. */
const STALE_MS = 120_000;

// Ordre d'insertion = ordre d'arrivée : le client les rejoue dans cet ordre.
const open = new Map<string, { e: ServerEvent; at: number }>();

function put(key: string, e: ServerEvent, now: number): void {
  open.delete(key);
  open.set(key, { e, at: now });
  if (open.size > MAX_ACTIONS) open.delete(open.keys().next().value as string);
}

/** Note un événement diffusé : début d'outil ou état d'un run gardé, fin d'outil ou de run retirée. */
export function noteBureauAction(e: ServerEvent, now = Date.now()): void {
  if (e.type === "cli.hook" && e.agent) {
    if (e.event === "PreToolUse" || e.decision === "deny") put(`hook:${e.runId}`, e, now);
    else if (e.event === "PostToolUse" || e.event === "PostToolUseFailure") open.delete(`hook:${e.runId}`);
  } else if (e.type === "cli.state" && e.agent) {
    if (e.state !== "ended") put(`state:${e.runId}`, e, now);
    else { open.delete(`state:${e.runId}`); open.delete(`hook:${e.runId}`); }
  } else if (e.type === "agentic.tool") {
    if (e.phase === "start") put(`agentic:${e.runId}`, e, now);
    else open.delete(`agentic:${e.runId}`);
  }
}

/** Actions en cours avec leur âge (ms), de la plus ancienne à la plus récente ; les périmées sont oubliées. */
export function bureauActions(now = Date.now()): Array<{ event: ServerEvent; ageMs: number }> {
  for (const [key, { at }] of open) if (now - at > STALE_MS) open.delete(key);
  return [...open.values()].map(({ e, at }) => ({ event: e, ageMs: now - at }));
}
