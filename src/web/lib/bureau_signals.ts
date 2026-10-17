// Le bureau v3 (PR 9) : signaux au poste, tirés du vrai travail et de rien d'autre (décision D4) : écran
// réglé sur l'outil en cours, glyphes (attente d'accord, garde-fou, compactage), fête d'un run vu en cours
// sans interruption depuis au moins 60 s qui passe à `done` (plus court : étincelle ; un échec : rien).

import type { AgenticLite, AgentView, EngineLite } from "./bureau_state.ts";
import { lookFor } from "./pixel_avatars.ts";
import type { LiveAction, Verb } from "./bureau_live.ts";
import type { Screen } from "./office_draw.ts";
import { CHEER_MS, type Glyph } from "./office_fx.ts";
import type { ServerEvent } from "./types.ts";

/** Seuil de l'acclamation (mesure reprise de Munder Difflin, `CHEER_MIN_BUSY_MS`). */
export const CHEER_MIN_BUSY_MS = 60_000;
export const SPARK_MS = 900;

export interface Signals {
  /** Tâche vue « en cours » sans interruption : pour chacune de ses IA, le début observé (ms). */
  busy: Record<string, Record<string, number>>;
  /** Palier du garde-fou reçu en direct par run (`agentic:<id>`, `engine:<id>`) ; prime sur les runs relus. */
  guards: Record<string, string>;
  /** Fin réelle d'un travail, par IA : acclamation ou étincelle, et sa date. */
  fx: Record<string, { kind: "cheer" | "spark"; at: number; /** projets de la tâche finie : l'effet ne se montre que chez eux (et en vue globale) */ projects?: string[] }>;
  /** Projets de chaque tâche en cours vue, pour dater la provenance d'une fin. */
  taskProjects: Record<string, string[]>;
  /** Outils réellement en cours (`<IA>|<run>|<outil>`) : du début de l'outil à sa fin. */
  tools: Record<string, true>;
  /** Tâches mises en pause en direct : la relecture encore « en cours » ne relance pas leur compte. */
  held: Record<string, true>;
  /** IA arrêtée par le garde-fou, et ses tâches d'alors : dit encore après la fin du run, jusqu'à un autre travail. */
  stopped: Record<string, string[]>;
  /** Projets des tâches arrêtées au moment de l'arrêt, par IA : l'arrêt ne se montre que dans eux (et dans la vue globale). */
  stopProjects: Record<string, string[]>;
}
export const EMPTY_SIGNALS: Signals = { busy: {}, guards: {}, fx: {}, tools: {}, held: {}, stopped: {}, stopProjects: {}, taskProjects: {} };
export type SignalEvent = ServerEvent | { type: "bureau.view"; agents: AgentView[] } | { type: "bureau.reset" } | { type: "bureau.stopped"; key: string; tasks: string[]; projects?: string[] };

/** Statuts où un run travaille encore (agentique, mission, workflow). */
const RUNNING = new Set(["running", "created", "planning", "executing", "reviewing", "delivering"]);
const FX_MS = { cheer: CHEER_MS, spark: SPARK_MS };
const FINISHED: Partial<Record<ServerEvent["type"], string>> = { "agentic.run": "agentic", "engine.run": "engine", "workflow.update": "workflow" };

export function reduceSignals(s: Signals, e: SignalEvent, now: number): Signals {
  // Reconnexion : des événements ont pu être perdus ; travail observé et paliers repartent des runs relus.
  if (e.type === "bureau.reset") return { ...EMPTY_SIGNALS, fx: s.fx, stopped: s.stopped, stopProjects: s.stopProjects };
  if (e.type === "bureau.stopped") return s.stopped[e.key] ? s : { ...s, stopped: { ...s.stopped, [e.key]: e.tasks }, stopProjects: { ...s.stopProjects, [e.key]: e.projects ?? [] } };
  if (e.type === "bureau.view") {
    const busy: Signals["busy"] = {};
    const taskProjects: Signals["taskProjects"] = {};
    const seen = new Set(e.agents.flatMap((a) => a.tasks.map((t) => t.id)));
    const held = Object.fromEntries(Object.keys(s.held).filter((id) => seen.has(id)).map((id) => [id, true as const]));
    for (const a of e.agents) for (const t of a.tasks) {
      if (t.status !== "en cours" || held[t.id]) continue;
      // Une IA arrivée en cours de route (relecteur) compte depuis son arrivée.
      busy[t.id] = { ...busy[t.id], [a.key]: s.busy[t.id]?.[a.key] ?? now };
      taskProjects[t.id] = t.projects ?? [];
    }
    // Un autre travail en cours efface l'arrêt retenu.
    const stopped = Object.fromEntries(Object.entries(s.stopped).filter(([k, ids]) =>
      !e.agents.some((a) => a.key === k && a.tasks.some((t) => t.status === "en cours" && !ids.includes(t.id)))));
    return JSON.stringify([busy, held, stopped, taskProjects]) === JSON.stringify([s.busy, s.held, s.stopped, s.taskProjects]) ? s : { ...s, busy, held, stopped, taskProjects };
  }
  if (e.type === "cli.hook" || e.type === "cli.state" || e.type === "agentic.tool") {
    const next = tools(s.tools, e);
    if (next === s.tools) return s;
    // Un outil qui démarre hors des runs arrêtés : l'IA travaille de nouveau, l'arrêt retenu s'efface.
    const started = Object.keys(next).filter((k) => !s.tools[k]).map((k) => k.split("|"));
    const stopped = Object.fromEntries(Object.entries(s.stopped).filter(([key, ids]) =>
      !started.some(([k, run]) => k === key && !ids.some((id) => id.endsWith(`:${run}`)))));
    return { ...s, tools: next, stopped };
  }
  // Une IA qui se met à répondre travaille de nouveau.
  const author = e.type === "message.created" && ["pending", "streaming"].includes(e.message?.status) && typeof e.message.author_id === "string" ? e.message.author_id : null;
  if (author) return { ...s, stopped: Object.fromEntries(Object.entries(s.stopped).filter(([k]) => k !== (lookFor(author) ?? author))) };
  if (e.type === "run.guard") return { ...s, guards: { ...s.guards, [`${e.surface}:${e.runId}`]: e.level } };
  const surface = FINISHED[e.type];
  if (!surface) return s;
  const { runId, workflowId, status } = e as { runId?: string; workflowId?: string; status: string };
  const id = `${surface}:${runId ?? workflowId}`;
  const { [id]: _held, ...held } = s.held;
  // Reprise en direct : le compte repart à la prochaine relecture.
  if (RUNNING.has(status)) return _held ? { ...s, held } : s;
  const b = s.busy[id];
  const { [id]: _done, ...busy } = s.busy;
  // Pause, échec ou arrêt reçus en direct : le compte s'arrête tout de suite, sans fête.
  if (status !== "done") return { ...s, busy, held: { ...s.held, [id]: true } };
  // Fini : tenu hors du compte jusqu'à ce que la relecture ne montre plus la tâche (pas de seconde fête).
  if (!b || (e.type === "agentic.run" && typeof e.missionId === "string" && e.missionId)) return { ...s, busy, held: { ...s.held, [id]: true } };
  const fx = Object.fromEntries(Object.entries(b).map(([k, since]) => [k, { kind: now - since >= CHEER_MIN_BUSY_MS ? "cheer" as const : "spark" as const, at: now, projects: s.taskProjects[id] ?? [] }]));
  return { ...s, busy, held: { ...s.held, [id]: true }, fx: { ...s.fx, ...fx } };
}

/** Outils en cours après un événement de hook ou d'outil agentique. */
function tools(cur: Signals["tools"], e: Extract<ServerEvent, { type: "cli.hook" | "cli.state" | "agentic.tool" }>): Signals["tools"] {
  let on: boolean;
  if (e.type === "agentic.tool") on = e.phase === "start";
  // Un état de run (attente, compactage) ne touche pas l'outil, sauf la fin du run.
  else if (e.type === "cli.state") { if (e.state !== "ended" && e.state !== "stopped") return cur; on = false; }
  else if (e.event === "PreToolUse" && e.decision !== "deny") on = true;
  else if (e.decision === "deny" || e.event === "PostToolUse" || e.event === "PostToolUseFailure") on = false;
  else return cur;
  const ids: unknown[] = e.type === "agentic.tool" ? (Array.isArray(e.agentIds) ? e.agentIds : []) : e.agent ? [e.agent] : [];
  // Trame mal formée (forme non vérifiée par le WebSocket) : ignorée.
  if (typeof e.runId !== "string" || !ids.every((id): id is string => typeof id === "string")) return cur;
  // Outils parallèles d'une CLI : chacun par son identifiant ; la fin du run les ferme tous.
  const tool = e.type === "cli.hook" && typeof e.toolUseId === "string" ? e.toolUseId : "";
  const next = { ...cur };
  for (const id of ids as string[]) {
    const run = `${lookFor(id) ?? id}|${e.runId}|`;
    if (on) next[run + tool] = true;
    else for (const k of Object.keys(next)) if (e.type === "cli.state" ? k.startsWith(run) : k === run + tool) delete next[k];
  }
  return ids.length ? next : cur;
}

/** Délai (ms) avant la fin de la prochaine fête en cours, ou `null`. */
export function nextFx(s: Signals, now: number): number | null {
  const left = Object.values(s.fx).map((f) => f.at + FX_MS[f.kind] + 1 - now).filter((d) => d > 0);
  return left.length ? Math.min(...left) : null;
}

const STOPPED = new Set<Verb>(["feuvert", "question", "termine"]);
const FAMILY: Partial<Record<Verb, Screen>> = { modifier: "frappe", commande: "frappe", liste: "frappe", lire: "lecture", fichiers: "lecture", web: "lecture", savoir: "lecture" };

/** `cheer` : début de l'acclamation (ms) ; `halted` : tâches (et run piloté) arrêtées par le garde-fou, seules retenues après le run. */
export interface AgentSignals { screen: Screen; glyph: Glyph | null; cheer: number | null; halted: string[] }

/** Signal qui bouge (écran, halo, glyphe animé) : lui seul tient la boucle de la scène ; l'arrêt est immobile. */
export const animated = (g: AgentSignals): boolean => g.screen !== null || (g.glyph !== null && g.glyph !== "arret");

/** Signaux d'une IA : `act` = son action réelle en ce moment (« Qui fait quoi ») ; `runs` : runs actifs relus. */
export function agentSignals(a: AgentView, act: LiveAction | undefined, s: Signals, runs: { agentic: AgenticLite[] | null; engine: EngineLite[] | null }, now: number, project: string | null = null): AgentSignals {
  // Un workflow en pause ne travaille pas : il faut une tâche vraiment « en cours ».
  const working = a.status === "working" && !a.stale && a.tasks.some((t) => t.status === "en cours");
  const engine = runs.engine ?? [];
  const level = (id: string): string | undefined => s.guards[id] ?? (id.startsWith("engine:") ? engine.find((r) => `engine:${r.id}` === id) : runs.agentic?.find((r) => `agentic:${r.id}` === id))?.guard;
  // Une mission compte aussi le run agentique qu'elle pilote, pour les seules IA de ce run.
  const perTask = a.tasks.map((t) => {
    const piloted = engine.find((r) => `engine:${r.id}` === t.id)?.agenticRunId;
    const mine = runs.agentic?.find((r) => r.id === piloted)?.agentIds.some((id) => (lookFor(id) ?? id) === a.key);
    return piloted && mine ? [t.id, `agentic:${piloted}`] : [t.id];
  });
  const levels = perTask.flat().map(level);
  const halted = perTask.filter((ids) => ids.some((id) => level(id) === "stopped")).flat();
  // Frappe ou lecture seulement pendant un outil réellement en cours ; outil de famille inconnue : écran
  // allumé, sans frappe. Attente ou fin reçue en direct : écran éteint sans attendre la relecture.
  // Seul l’outil exact de l’action montrée anime l’écran, même si son run a d’autres outils ouverts.
  const toolOn = act !== undefined && !!s.tools[`${a.key}|${act.run}|${act.toolUseId ?? ""}`];
  // Un arrêt retenu après la fin du run ne se montre que dans le projet où il a eu lieu (et dans la vue globale).
  const stopped = halted.length > 0 || (!!s.stopped[a.key] && (project === null || !!s.stopProjects[a.key]?.includes(project)));
  const screen = stopped || (act && STOPPED.has(act.verb)) ? null
    : toolOn && act?.source === "tool" && act.verb !== "refus" ? FAMILY[act.verb] ?? "doc" : working ? "doc" : null;
  const fx = s.fx[a.key];
  const live = (kind: "cheer" | "spark"): boolean => fx?.kind === kind && now - fx.at < FX_MS[kind] && (project === null || !!fx.projects?.includes(project));
  const glyph: Glyph | null = a.status === "waiting" || act?.verb === "feuvert" || act?.verb === "question" ? "attente"
    : stopped ? "arret"
    : levels.includes("constrained") ? "freine"
    : act?.verb === "memoire" ? "rangement"
    : live("spark") ? "etincelle" : null;
  return { screen, glyph, cheer: live("cheer") ? fx.at : null, halted };
}
