// Le bureau v3 : ce que chaque IA fait en ce moment, tiré des événements temps
// réel (hooks des CLI, outils des tâches autonomes, réflexion, attentes). Les phases
// de mission (`engine.phase`) ne disent pas quelle IA les mène : pas de bulle plutôt
// qu'une IA devinée (spec 023 §A.3). Texte = verbe FIXE de la liste fermée ci-dessous,
// suivi au plus d'un objet court déjà filtré par le serveur (D5). Jamais de texte du
// modèle ni d'argument brut. Un événement sans IA identifiée ne fait parler personne.

import { parseQuota, type ConvProjects, type EngineLite, type LiveState, type Task } from "./bureau_state.ts";
import { lookFor } from "./pixel_avatars.ts";
import type { ServerEvent } from "./types.ts";

export type BubbleIcon = "lire" | "ecrire" | "commande" | "chercher" | "web" | "reflechir" | "attendre" | "refuse" | "livrer";

/** Liste fermée : texte sans objet, texte avec objet (`{o}`) ou `null`, icône. */
export const VERBS = {
  lire: ["lit un document", "lit {o}", "lire"], fichiers: ["lit des fichiers", null, "chercher"],
  modifier: ["modifie un fichier", "modifie {o}", "ecrire"], commande: ["lance une commande", "lance une commande {o}", "commande"],
  web: ["cherche sur le web", "consulte {o}", "web"], soustache: ["confie une sous-tâche", null, "livrer"],
  liste: ["met à jour sa liste", null, "ecrire"], savoir: ["prend un savoir-faire", null, "lire"],
  externe: ["utilise un outil externe", null, "commande"], travaille: ["travaille", null, "commande"],
  refus: ["action refusée par boby", null, "refuse"], feuvert: ["attend votre feu vert", null, "attendre"],
  question: ["a une question pour vous", null, "attendre"], memoire: ["fait de la place dans sa mémoire", null, "reflechir"],
  reflechit: ["…", null, "reflechir"],
  termine: ["a terminé, à relire", null, "livrer"],
} as const satisfies Record<string, readonly [string, string | null, BubbleIcon]>;

export type Verb = keyof typeof VERBS;
type Source = "tool" | "state" | "thinking";
/** `run` : run (ou réponse) qui l'a émise ; `parent` : run agentique piloté ; `at` : dernière confirmation (ms). */
export interface LiveAction { verb: Verb; object?: string; source: Source; run: string; parent?: string; toolUseId?: string; at: number }

/** Une bulle par IA au plus toutes les 1,5 s ; la plus récente attend son tour. */
export const BUBBLE_GAP_MS = 1_500;
/** Sans nouvelles depuis 2 min, l'action n'est plus montrée (spec 023, `stale_after_s`). */
export const ACTION_STALE_MS = 120_000;

/** `active` : action en cours de chaque run (ou réponse) ; `shown`/`pending` : bulle affichée et suivante. */
interface Slot { active: Record<string, LiveAction>; shown: LiveAction | null; shownAt: number; pending?: LiveAction | null }
/** `authors` : réponse en cours → IA qui l'écrit (pour `message.thinking`). */
export interface BureauLive { agents: Record<string, Slot>; authors: Record<string, string>; pausedAt: Record<string, number> }
export const EMPTY_BUREAU_LIVE: BureauLive = { agents: {}, authors: {}, pausedAt: {} };

/** Défense en profondeur : l'objet doit déjà avoir la forme que le serveur garantit. */
const SAFE_OBJECT = /^[A-Za-z0-9._-]{1,32}$/;

export const actionText = ({ verb, object }: LiveAction): string =>
  (object && VERBS[verb][1] && SAFE_OBJECT.test(object) ? (VERBS[verb][1] as string).replace("{o}", object) : VERBS[verb][0]);
export const actionIcon = (a: LiveAction): BubbleIcon => VERBS[a.verb][2];

const CLI_TOOLS: Record<string, Verb> = { Read: "lire", NotebookRead: "lire", Grep: "fichiers", Glob: "fichiers", LS: "fichiers", Edit: "modifier", Write: "modifier",
  MultiEdit: "modifier", NotebookEdit: "modifier", Bash: "commande", WebFetch: "web", WebSearch: "web", Task: "soustache", Agent: "soustache", TodoWrite: "liste", Skill: "savoir" };

/** Outil d'une IA en ligne de commande (spec 023 §A.3, lignes 2 à 9) ; inconnu → « travaille ». */
export const cliVerb = (toolName = ""): Verb => (Object.hasOwn(CLI_TOOLS, toolName) ? CLI_TOOLS[toolName] : toolName.startsWith("mcp__") ? "externe" : "travaille");

/** Fonction d'une tâche autonome (`serveur__outil`, voir `sanitizeFnName`) ; inconnue → « travaille ». */
export function agenticVerb(fnName: string): Verb {
  const [server, tool = ""] = fnName.split("__", 2);
  if (server === "tavily" || server === "web" || server === "fetch") return "web";
  if (server !== "filesystem") return "travaille";
  if (/^(read_|get_file_info)/.test(tool)) return "lire";
  if (/^(list_|directory_tree|search_files)/.test(tool)) return "fichiers";
  return /^(write_file|edit_file|create_directory|move_file)/.test(tool) ? "modifier" : "travaille";
}

const STATE_VERB: Record<string, Verb> = { waiting_permission: "feuvert", waiting_human: "question", compacting: "memoire", stopped: "termine" };
const keyOf = (id: string): string => lookFor(id) ?? id;
const latestOf = (x: Slot): LiveAction | null => (x.pending !== undefined ? x.pending : x.shown);
const same = (a: LiveAction | null, b: LiveAction | null): boolean => a === b || (!!a && !!b && a.verb === b.verb && a.object === b.object);
const isWait = (a: LiveAction): boolean => VERBS[a.verb][2] === "attendre";

/** Promeut l'action en attente si son tour est venu. */
const settle = (x: Slot, now: number): Slot => (x.pending === undefined || now - x.shownAt < BUBBLE_GAP_MS ? x : { ...x, shown: x.pending, shownAt: x.shownAt + BUBBLE_GAP_MS, pending: undefined });

/** Action à montrer parmi les runs en cours de l'IA : une attente d'abord, sinon la plus récente. */
const pick = (active: Record<string, LiveAction>, now: number): LiveAction | null =>
  Object.values(active).filter((a) => now - a.at <= ACTION_STALE_MS).sort((a, b) => Number(isWait(b)) - Number(isWait(a)) || b.at - a.at)[0] ?? null;

/** Change les actions en cours de l'IA, puis sa bulle (une toutes les 1,5 s, sauf `force`). */
function update(s: BureauLive, key: string, f: (active: Record<string, LiveAction>) => Record<string, LiveAction>, now: number, force = false): BureauLive {
  const prev = s.agents[key] ?? { active: {}, shown: null, shownAt: -Infinity };
  const slot = settle(prev, now);
  const active = f(prev.active);
  const target = pick(active, now);
  const latest = latestOf(slot);
  let next: Slot;
  if (force) next = { active, shown: target, shownAt: now };
  // Rafale du même outil : la bulle reste, seule la date avance (spec 023 §A.4).
  else if (same(latest, target)) next = !target ? { ...slot, active } : slot.pending !== undefined ? { ...slot, active, pending: target } : { ...slot, active, shown: target };
  else if (now - slot.shownAt >= BUBBLE_GAP_MS) next = { active, shown: target, shownAt: now };
  else next = same(slot.shown, target) ? { active, shown: target, shownAt: slot.shownAt } : { ...slot, active, pending: target };
  return { ...s, agents: { ...s.agents, [key]: next } };
}

const set = (s: BureauLive, key: string, a: LiveAction, now: number): BureauLive =>
  now <= (s.pausedAt[key] ?? -Infinity) ? s : update(s, key, (act) => ({ ...act, [a.run]: a }), now);
/** Fin d'une action du run `run` venue de l'une des `sources` (une fin d'outil n'efface pas une attente). */
const end = (s: BureauLive, key: string, run: string, sources: Source[], now: number): BureauLive => {
  const a = s.agents[key]?.active[run];
  if (!a || !sources.includes(a.source)) return s;
  return update(s, key, ({ [run]: _gone, ...rest }) => rest, now);
};

const act = (verb: Verb, source: Source, run: string, at: number, object?: string): LiveAction => ({ verb, source, run, at, ...(object ? { object } : {}) });
/** Run agentique piloté par un run CLI (vue d'un projet). */
const parentOf = (e: { parentRunId?: string }): { parent?: string } => (e.parentRunId ? { parent: e.parentRunId } : {});

/** Applique un événement temps réel. */
export function reduceBureauLive(s: BureauLive, e: ServerEvent | { type: "bureau.reset" }, now: number): BureauLive {
  switch (e.type) {
    case "bureau.reset":
      return EMPTY_BUREAU_LIVE;
    case "cli.hook":
      if (!e.agent) return s;
      if (e.decision === "deny") return set(s, keyOf(e.agent), { ...act("refus", "tool", e.runId, now), ...parentOf(e) }, now);
      return e.event === "PreToolUse" ? set(s, keyOf(e.agent), { ...act(cliVerb(e.toolName), "tool", e.runId, now, e.object), ...(typeof e.toolUseId === "string" ? { toolUseId: e.toolUseId } : {}), ...(e.parentRunId ? { parent: e.parentRunId } : {}) }, now) : s;
    case "agentic.tool":
      // Trame mal formée (forme non vérifiée par `connectWs`) : ignorée.
      if (!Array.isArray(e.agentIds) || !e.agentIds.every((id) => typeof id === "string") || typeof e.fnName !== "string") return s;
      return [...new Set(e.agentIds.map(keyOf))].reduce((acc, k) => (e.phase === "start"
        ? set(acc, k, act(agenticVerb(e.fnName), "tool", e.runId, now, e.object), now) : end(acc, k, e.runId, ["tool"], now)), s);
    case "cli.state": {
      if (!e.agent) return s;
      const key = keyOf(e.agent);
      if (Object.hasOwn(STATE_VERB, e.state)) return set(s, key, { ...act(STATE_VERB[e.state], "state", e.runId, now), ...parentOf(e) }, now);
      return end(s, key, e.runId, e.state === "ended" ? ["tool", "state"] : ["state"], now);
    }
    case "cooldown":
    case "quota.update": {
      // Pause en direct (limite du fournisseur) : plus rien n'est « en cours », tout de suite.
      const id = e.type === "cooldown" ? e.connectorId : parseQuota(e.provider)?.full ? (parseQuota(e.provider) as { id: string }).id : null;
      if (!id) return s;
      const key = keyOf(id);
      return { ...update(s, key, () => ({}), now, true), pausedAt: { ...s.pausedAt, [key]: now } };
    }
    case "message.created": {
      const m = e.message;
      const live = (m.role === "assistant" || m.role === "judge") && (m.status === "pending" || m.status === "streaming");
      return live ? { ...s, authors: { ...s.authors, [m.id]: keyOf(m.author_id) } } : s;
    }
    case "message.thinking":
      return s.authors[e.messageId] ? set(s, s.authors[e.messageId], act("reflechit", "thinking", e.messageId, now), now) : s;
    case "message.done": {
      const key = s.authors[e.messageId];
      if (!key) return s;
      const { [e.messageId]: _done, ...authors } = s.authors;
      return { ...end(s, key, e.messageId, ["thinking"], now), authors };
    }
    default:
      return s;
  }
}

const SNAPSHOT_TYPES = new Set(["cli.hook", "cli.state", "agentic.tool"]);
/**
 * Actions déjà en cours relues (`GET /api/bureau/actions`), datées de leur âge pour être rejouées
 * (la péremption part de l'événement d'origine) ; les formes inattendues sont ignorées.
 */
export function parseBureauActions(r: unknown, now: number): Array<{ event: ServerEvent; at: number }> {
  const items = (r as { events?: unknown } | null)?.events;
  if (!Array.isArray(items)) return [];
  return items.flatMap((item) => {
    const { event: x, ageMs } = (item ?? {}) as { event?: { type?: unknown; runId?: unknown; toolName?: unknown; agent?: unknown } | null; ageMs?: unknown };
    const ok = !!x && typeof x === "object" && SNAPSHOT_TYPES.has(x.type as string) && typeof x.runId === "string"
      && (x.toolName === undefined || typeof x.toolName === "string") && (x.agent === undefined || typeof x.agent === "string")
      && typeof ageMs === "number" && Number.isFinite(ageMs) && ageMs >= 0;
    return ok ? [{ event: x as ServerEvent, at: now - (ageMs as number) }] : [];
  });
}

/** Run dont l'événement pose ou finit une action ou un outil (il prime alors sur l'instantané en cours de relecture), sinon `null`. */
export function movesAction(e: ServerEvent): string | null {
  if (e.type === "cli.hook") return e.agent && (["PreToolUse", "PostToolUse", "PostToolUseFailure"].includes(e.event) || e.decision === "deny") ? e.runId : null;
  if (e.type === "cli.state") return e.agent ? e.runId : null;
  return e.type === "agentic.tool" ? e.runId : null;
}

/** Action affichée maintenant pour l'IA `key` (personnage, sinon id du connecteur), ou `null`. */
export function currentAction(s: BureauLive, key: string, now: number): LiveAction | null {
  const slot = s.agents[key] && settle(s.agents[key], now);
  if (!slot) return null;
  const a = slot.shown;
  return a && now - a.at <= ACTION_STALE_MS ? a : now - slot.shownAt >= BUBBLE_GAP_MS ? pick(slot.active, now) : null;
}

/** Action réelle de l'IA `key` en ce moment, sans le rythme des bulles (« Qui fait quoi »), parmi celles que `keep` retient, ou `null`. */
export const latestAction = (s: BureauLive, key: string, now: number, keep: (a: LiveAction) => boolean = () => true): LiveAction | null =>
  (s.agents[key] ? pick(Object.fromEntries(Object.entries(s.agents[key].active).filter(([, a]) => keep(a))), now) : null);

/** Délai (ms) avant que la prochaine action en cours ne soit périmée (`ACTION_STALE_MS`), ou `null`. */
export function nextStale(s: BureauLive, now: number): number | null {
  const left = Object.values(s.agents).flatMap((x) => Object.values(x.active)).map((a) => a.at + ACTION_STALE_MS + 1 - now).filter((d) => d > 0);
  return left.length ? Math.min(...left) : null;
}

/** Délai (ms) avant le prochain changement de bulle en attente, ou `null`. */
export function nextChange(s: BureauLive, now: number): number | null {
  // Une attente échue est déjà affichée (`currentAction`) : rien à reprogrammer.
  const waits = Object.values(s.agents).filter((x) => x.pending !== undefined).map((x) => x.shownAt + BUBBLE_GAP_MS - now).filter((d) => d > 0);
  return waits.length ? Math.min(...waits) : null;
}

/**
 * Priorité de la spec 023 (§A.3). Une IA en pause montre sa pause, sauf action plus récente que la
 * dernière relecture (`polledAt`). Une IA qui attend votre accord le montre, sauf action d'attente ou
 * action du run qui attendait, plus récente que la relecture (`waitingRuns` : repris après votre accord).
 */
export function shownAction(a: LiveAction | null, agent: { status: string; waitingRuns: string[] }, polledAt: number): LiveAction | null {
  if (!a) return null;
  if (agent.status === "cooldown") return a.at > polledAt ? a : null;
  if (agent.status !== "waiting" || isWait(a)) return a;
  const resumed = agent.waitingRuns.includes(a.run) || (a.parent !== undefined && agent.waitingRuns.includes(a.parent));
  return resumed && a.at > polledAt ? a : null;
}

/** Runs agentiques des tâches (le sien, ou celui que pilote la mission) : où une action du projet peut naître. */
export const taskRuns = (tasks: Task[], engine: EngineLite[] | null): string[] => tasks.flatMap((t) => {
  const run = t.surface === "agentic" ? t.id.slice("agentic:".length) : t.surface === "engine" ? engine?.find((r) => `engine:${r.id}` === t.id)?.agenticRunId : null;
  return run ? [run] : [];
});
/** Réponses en cours dans une conversation du projet : leur réflexion appartient au projet. */
export const projectMessages = (msgConv: LiveState["msgConv"], convProjects: ConvProjects | null | undefined, project: string): string[] =>
  Object.entries(msgConv).filter(([, r]) => convProjects?.[r.conv] === project).map(([id]) => id);
/** Le run (ou le run qu'il pilote) fait partie de `runs`. */
export const runIn = (run: string, parent: string | undefined, runs: string[]): boolean => runs.includes(run) || (parent !== undefined && runs.includes(parent));

/** Runs qui attendent votre accord : tâche autonome, ou run piloté par une mission. */
export const waitingRuns = (tasks: Task[], engine: EngineLite[] | null): string[] => tasks.filter((t) => t.status === "attend votre accord").map((t) =>
  (t.surface === "agentic" ? t.id.slice("agentic:".length) : engine?.find((r) => `engine:${r.id}` === t.id)?.agenticRunId ?? ""));
