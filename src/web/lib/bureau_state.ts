// Le bureau (spec 023) : état de chaque IA déduit des vraies données, jamais
// deviné. Sources : connecteurs, runs agentiques, missions, workflows, « À
// valider », quotas (lus toutes les 8 s) et événements WebSocket (discussions,
// limites). Un travail que rien ne rattache à une IA reste « sans IA
// identifiée » au lieu d'être posé sur un personnage au hasard.

import { lookFor, type LookKey } from "./pixel_avatars.ts";
import type { DayTarget } from "./my_day.ts";
import type { Place } from "./office_scene.ts";
import type { ServerEvent } from "./types.ts";
import { measuredCost } from "./dashboard.ts";

export type AgentStatus = "working" | "meeting" | "waiting" | "cooldown" | "idle" | "unknown";
export type Surface = "agentic" | "engine" | "workflow" | "discussion";

export interface Step {
  label: string;
  state: "done" | "now" | "todo";
}

export interface Task {
  id: string;
  surface: Surface;
  title: string;
  /** État lisible (« en cours », « attend votre accord »…). */
  status: string;
  /** Écran existant qui montre ce travail ; `null` si aucun ne le montre. */
  target: DayTarget | null;
  steps: Step[];
  detail: string | null;
  /** Coût mesuré par le serveur ; null = non mesuré. */
  costUsd: number | null;
  /** Ce coût est une estimation. */
  costEstimated?: boolean;
  /**
   * Travail arrêtable depuis le bureau : un workflow par sa route d'annulation (seulement en
   * pause, car elle n'interrompt pas une exécution déjà lancée), une tâche autonome ou une
   * mission en cours par leur route d'arrêt (selon `surface`).
   */
  cancelId: string | null;
  /** Dernières nouvelles (ms), si la source les date. */
  at: number | null;
  /** Projets du travail d'après le serveur ; vide : sans projet connu. */
  projects?: string[];
}

export interface AgentView {
  /** Personnage s'il y en a un, sinon l'id du connecteur. */
  key: string;
  look: LookKey | null;
  name: string;
  connectorId: string;
  status: AgentStatus;
  place: Place;
  bubble: string;
  /** Texte de la ligne « Qui fait quoi ». */
  line: string;
  tasks: Task[];
  /** Fin de la pause connue (ms), sinon `null`. */
  resumeAt: number | null;
  /** Au travail mais sans nouvelles depuis `STALE_MS` : on ne l'anime plus. */
  stale: boolean;
}

export interface BureauView {
  /** La liste des connecteurs a été lue au moins une fois. */
  known: boolean;
  agents: AgentView[];
  offline: Array<{ id: string; name: string; look: LookKey | null }>;
  unattributed: Task[];
  /** Demandes à valider qu'aucune donnée ne rattache à une IA. */
  pendingOther: number;
  pendingTotal: number | null;
  /** Vue d'un projet : demandes de votre accord hors de ce projet (travaux et demandes sans IA ; 0 dans « Tous »). */
  waitingElsewhere: number;
  /** Demandes dont le projet reste inconnu, jamais annoncées comme extérieures. */
  waitingUnknown: number;
  /** Vue d'un projet : demandes de votre accord dans ce projet, avec ou sans IA. */
  waitingHere: number;
  /** Runs, missions et workflows lus au moins une fois : sans eux, « rien en cours » n'est pas établi. */
  tasksKnown: boolean;
}

// ── Lecture prudente des réponses du serveur ─────────────────────────────

const isStr = (v: unknown): v is string => typeof v === "string";
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null);
/** Tableau `key` d'une réponse, `null` si la réponse est inexploitable. */
function list(res: unknown, key: string): Record<string, unknown>[] | null {
  const o = obj(res);
  const arr = o ? o[key] : null;
  return Array.isArray(arr) ? arr.map(obj).filter((x): x is Record<string, unknown> => x !== null) : null;
}

export interface ConnectorLite { id: string; name: string; enabled: boolean; ready: boolean; checked: boolean; cooldownUntil: number | null }
export function parseConnectors(res: unknown): ConnectorLite[] | null {
  const rows = list(res, "connectors");
  if (!rows) return null;
  return rows.filter((c) => isStr(c.id)).map((c) => {
    const h = obj(c.health);
    return {
      id: c.id as string,
      name: isStr(c.displayName) ? c.displayName : (c.id as string),
      enabled: c.enabled === true,
      ready: c.request_ready === true,
      checked: h !== null,
      cooldownUntil: h && isNum(h.cooldownUntil) ? h.cooldownUntil : null,
    };
  });
}

/** `agent_ids` du serveur : IA du registre qui font le travail (vide : sans IA identifiée). */
const agentIds = (v: unknown): string[] => (Array.isArray(v) ? v.filter(isStr) : []);
/** Projet du serveur, seulement s'il est donné. */
const projectOf = (v: unknown): { projectId?: string } => (isStr(v) && v ? { projectId: v } : {});

const time = (v: unknown): number | null => {
  const t = isStr(v) ? Date.parse(v) : NaN;
  return Number.isNaN(t) ? null : t;
};

/** Coût mesuré d'un travail (voir `measuredCost`). */
export type Cost = ReturnType<typeof measuredCost>;
/** Champs de coût d'une tâche du bureau. */
const taskCost = (c: Cost | undefined): Pick<Task, "costUsd" | "costEstimated"> => (c ? { costUsd: c.usd, costEstimated: c.estimated } : { costUsd: null });

export interface AgenticLite { id: string; conversationId?: string; goal: string; model: string; status: string; iterations: number; toolCalls: number; updatedAt: number | null; cost?: Cost; agentIds: string[]; projectId?: string; guard?: string }
export function parseAgentic(res: unknown): AgenticLite[] | null {
  const rows = list(res, "runs");
  if (!rows) return null;
  return rows.filter((r) => isStr(r.id) && isStr(r.status)).map((r) => ({
    id: r.id as string, goal: isStr(r.goal) ? r.goal : "", model: isStr(r.model) ? r.model : "", status: r.status as string,
    ...(isStr(r.conversation_id) ? { conversationId: r.conversation_id } : {}),
    iterations: isNum(r.iterations) ? r.iterations : 0, toolCalls: isNum(r.tool_calls) ? r.tool_calls : 0, updatedAt: time(r.updated_at),
    cost: measuredCost(r.cost_usd, r.cost_kind),
    agentIds: agentIds(r.agent_ids), ...projectOf(r.project_id),
    ...(isStr(r.guard_level) ? { guard: r.guard_level } : {}),
  }));
}

/** Un run lu seul (`GET /api/agentic/runs/:id`). */
export function parseAgenticOne(res: unknown): AgenticLite | null {
  const o = obj(res);
  const runs = parseAgentic({ runs: o ? [o.run] : [] });
  return runs && runs.length ? runs[0] : null;
}

/** Runs pilotés par une mission active mais absents des listes actives (déjà terminés) : à lire un par un. */
export function missingRuns(engine: EngineLite[] | null, agentic: AgenticLite[] | null): string[] {
  const have = new Set((agentic ?? []).map((r) => r.id));
  return (engine ?? []).filter((r) => ACTIVE_ENGINE.has(r.status) && r.agenticRunId !== null && !have.has(r.agenticRunId)).map((r) => r.agenticRunId as string);
}

export interface EngineLite { id: string; goal: string; status: string; phase: string | null; agenticRunId: string | null; updatedAt: number | null; cost?: Cost; agentIds: string[]; projectId?: string; guard?: string }
export function parseEngine(res: unknown): EngineLite[] | null {
  const rows = list(res, "runs");
  if (!rows) return null;
  return rows.filter((r) => isStr(r.id) && isStr(r.status)).map((r) => ({
    id: r.id as string, goal: isStr(r.goal) ? r.goal : "", status: r.status as string,
    phase: isStr(r.phase) ? r.phase : null, agenticRunId: isStr(r.agentic_run_id) ? r.agentic_run_id : null, updatedAt: time(r.updated_at),
    cost: measuredCost(r.cost_usd, r.cost_kind),
    agentIds: agentIds(r.agent_ids), ...projectOf(r.project_id),
    ...(isStr(r.guard_level) ? { guard: r.guard_level } : {}),
  }));
}

export interface WorkflowLite { id: string; title: string; status: string; steps: string[]; current: number; cost?: Cost; agentIds: string[]; projectIds?: string[]; awaitingConfirmation?: boolean }
export function parseWorkflows(res: unknown): WorkflowLite[] | null {
  const rows = list(res, "workflows");
  if (!rows) return null;
  return rows.filter((w) => isStr(w.id) && isStr(w.status)).map((w) => ({
    id: w.id as string,
    title: isStr(w.title) && w.title ? w.title : isStr(w.goal) ? w.goal : "",
    status: w.status as string,
    steps: Array.isArray(w.dag) ? w.dag.map((s) => { const o = obj(s); return o && isStr(o.description) && o.description ? o.description : o && isStr(o.tool_id) ? o.tool_id : "étape"; }) : [],
    current: isNum(w.current_step) ? w.current_step : 0,
    // `cost_usd` vaut 0 tant que rien n'est mesuré : seule sa nature (`cost_kind`) le qualifie.
    cost: measuredCost(w.cost_usd, w.cost_kind),
    agentIds: agentIds(w.agent_ids),
    ...(Array.isArray(w.project_ids) ? { projectIds: agentIds(w.project_ids) } : {}),
    ...(typeof w.awaiting_confirmation === "boolean" ? { awaitingConfirmation: w.awaiting_confirmation } : {}),
  }));
}

export interface ProjectLite { id: string; name: string }
/** Projets actifs (`GET /api/projects`) pour le choix du projet. */
export function parseProjects(res: unknown): ProjectLite[] | null {
  const rows = list(res, "projects");
  return rows ? rows.filter((p) => isStr(p.id) && isStr(p.name)).map((p) => ({ id: p.id as string, name: p.name as string })) : null;
}

/** Projet mémorisé, seulement s'il figure dans la liste lue ; sinon (liste pas encore lue, en échec, projet disparu) tous. */
export const activeProject = (chosen: string | null, projects: ProjectLite[] | null): string | null =>
  (chosen !== null && projects?.some((p) => p.id === chosen) ? chosen : null);

/** Conversation → projet (`GET /api/conversations`) ; `null` : conversation connue, sans projet. */
export type ConvProjects = Record<string, string | null>;
export function parseConvProjects(res: unknown): ConvProjects | null {
  const rows = list(res, "conversations");
  return rows ? Object.fromEntries(rows.filter((c) => isStr(c.id)).map((c) => [c.id, isStr(c.project_id) ? c.project_id : null])) : null;
}

/** Assistant d'une discussion (conversation → nom), d'après la liste des discussions et celle des assistants. */
export type ConvBots = Record<string, string>;
export function parseConvBots(convRes: unknown, assistantsRes: unknown): ConvBots | null {
  const rows = list(convRes, "conversations");
  const bots = list(assistantsRes, "assistants");
  if (!rows || !bots) return null;
  const names = new Map(bots.filter((b) => isStr(b.id) && isStr(b.name)).map((b) => [b.id as string, b.name as string]));
  return Object.fromEntries(rows.flatMap((c) => (isStr(c.id) && isStr(c.assistant_id) && names.has(c.assistant_id) ? [[c.id, names.get(c.assistant_id) as string]] : [])));
}

/** Assistants en train de répondre : une discussion d'assistant où une IA parle en ce moment. `agent` = l'IA qui le fait tourner. */
export function botsAtWork(live: LiveState, bots: ConvBots | null): Array<{ key: string; agent: string; name: string; at: number }> {
  if (!bots) return [];
  return Object.entries(live.convs).flatMap(([conv, c]) => {
    const author = Object.entries(c.authors).find(([, a]) => a.active)?.[0];
    return author && bots[conv] ? [{ key: `bot\n${conv}`, agent: author, name: bots[conv], at: c.at }] : [];
  });
}

/** Table relue fusionnée : rattachements déjà connus, puis la relecture, puis ceux reçus en direct (jamais écrasés par une relecture plus ancienne). */
export function mergeConvProjects(prev: ConvProjects | null, fresh: ConvProjects | null, bound: ConvProjects): ConvProjects | null {
  return fresh ? { ...prev, ...fresh, ...bound } : prev;
}

/** Conversation rattachée à un projet en direct (`conversation.project_bound`) ; sinon la même table. */
export function bindConvProject(map: ConvProjects | null, e: ServerEvent): ConvProjects | null {
  return map && e.type === "conversation.project_bound" ? { ...map, [e.conversationId]: e.projectId } : map;
}

/** Réponse dans une conversation absente de la table lue : son projet est à relire. */
export const unknownConversation = (map: ConvProjects | null, e: ServerEvent): boolean =>
  map !== null && e.type === "message.created" && !Object.hasOwn(map, e.message.conversation_id);

export interface DayLite { ids: string[]; total: number; conversations?: Record<string, string> }
export function parseDay(res: unknown): DayLite | null {
  const o = obj(res);
  const tv = o && o.ok === true ? obj(o.to_validate) : null;
  const items = tv ? list(tv, "items") : null;
  if (!tv || !items || !isNum(tv.total)) return null;
  const conversations = Object.fromEntries(items.flatMap(i => {
    const target = obj(i.target);
    return isStr(i.id) && isStr(target?.conversation_id) ? [[i.id, target.conversation_id]] : [];
  }));
  return { ids: items.map((i) => i.id).filter(isStr), total: tv.total, ...(Object.keys(conversations).length ? { conversations } : {}) };
}

export interface QuotaLite { id: string; full: boolean; resetsAt: number | null }
export function parseQuota(p: unknown): QuotaLite | null {
  const o = obj(p);
  if (!o || !isStr(o.id) || !Array.isArray(o.windows)) return null;
  const full = o.windows.map(obj).filter((w) => w && isNum(w.used_pct) && w.used_pct >= 100) as Record<string, unknown>[];
  const resets = full.map((w) => (isStr(w.resets_at) ? Date.parse(w.resets_at) : NaN)).filter((t) => !Number.isNaN(t));
  return { id: o.id, full: full.length > 0, resetsAt: resets.length ? Math.max(...resets) : null };
}
export function parseQuotas(res: unknown): QuotaLite[] | null {
  const rows = list(res, "providers");
  return rows ? rows.map(parseQuota).filter((q): q is QuotaLite => q !== null) : null;
}

// ── Événements temps réel ────────────────────────────────────────────────

export interface Speaker { round: number; at: number; active: boolean }
export interface LiveState {
  /** Discussions en cours : conversation → IA qui y parlent. */
  convs: Record<string, { at: number; authors: Record<string, Speaker> }>;
  msgConv: Record<string, { conv: string; author: string }>;
  cooldowns: Record<string, number>;
  quotas: Record<string, QuotaLite>;
}

export const EMPTY_LIVE: LiveState = { convs: {}, msgConv: {}, cooldowns: {}, quotas: {} };

/** Oubli des discussions suivies (montage, reconnexion) avant leur relecture. */
export type LiveAction = ServerEvent | { type: "bureau.reset" } | { type: "bureau.quotas" };

/** Applique un événement ; renvoie le même objet s'il ne concerne pas le bureau. */
export function reduceLive(s: LiveState, e: LiveAction, now: number): LiveState {
  switch (e.type) {
    case "bureau.reset":
      return { ...s, convs: {}, msgConv: {}, quotas: {} };
    case "bureau.quotas":
      return { ...s, quotas: {} };
    case "message.created": {
      const m = e.message;
      if (m.role !== "assistant" && m.role !== "judge") return s;
      const conv = s.convs[m.conversation_id] ?? { at: now, authors: {} };
      const active = m.status === "pending" || m.status === "streaming";
      return {
        ...s,
        convs: { ...s.convs, [m.conversation_id]: { at: now, authors: { ...conv.authors, [m.author_id]: { round: m.round, at: now, active } } } },
        msgConv: { ...s.msgConv, [m.id]: { conv: m.conversation_id, author: m.author_id } },
      };
    }
    case "message.chunk":
    case "message.chunk.batch":
    case "message.thinking":
    case "message.done": {
      const ref = s.msgConv[e.messageId];
      const conv = ref ? s.convs[ref.conv] : undefined;
      const sp = conv && ref ? conv.authors[ref.author] : undefined;
      if (!ref || !conv || !sp) return s;
      const active = e.type !== "message.done";
      const msgConv = { ...s.msgConv };
      // Réponse terminée : sa référence ne sert plus (pas d'accumulation sur un onglet ouvert longtemps).
      if (!active) delete msgConv[e.messageId];
      return { ...s, msgConv, convs: { ...s.convs, [ref.conv]: { at: now, authors: { ...conv.authors, [ref.author]: { ...sp, at: now, active } } } } };
    }
    case "turn.complete":
    case "discussion.stopped": {
      if (!s.convs[e.conversationId]) return s;
      const convs = { ...s.convs };
      delete convs[e.conversationId];
      const msgConv = Object.fromEntries(Object.entries(s.msgConv).filter(([, r]) => r.conv !== e.conversationId));
      return { ...s, convs, msgConv };
    }
    case "cooldown":
      return { ...s, cooldowns: { ...s.cooldowns, [e.connectorId]: e.until } };
    case "quota.update": {
      const q = parseQuota(e.provider);
      return q ? { ...s, quotas: { ...s.quotas, [q.id]: q } } : s;
    }
    default:
      return s;
  }
}

/** Conversations touchées depuis moins de 15 min, toutes : où une réponse peut être en cours. */
export function recentConversations(res: unknown, now: number): string[] {
  return (list(res, "conversations") ?? [])
    .filter((c) => isStr(c.id) && now - (time(c.updated_at) ?? 0) < FORGET_MS)
    .map((c) => c.id as string);
}

/** Réponses encore en cours d'une conversation relue, rejouées comme leurs événements de création. */
export function liveMessages(res: unknown): ServerEvent[] {
  return (list(res, "messages") ?? [])
    .filter((m) => isStr(m.id) && isStr(m.conversation_id) && isStr(m.author_id) && (m.status === "pending" || m.status === "streaming"))
    .map((m) => ({ type: "message.created", message: { ...m, round: isNum(m.round) ? m.round : 0 } }) as unknown as ServerEvent);
}

// ── Dérivation ───────────────────────────────────────────────────────────

/** Délai sans nouvelles avant de le dire (spec 023, `bureau.stale_after_s`). */
export const STALE_MS = 120_000;
/** Une discussion muette depuis 15 min n'est plus montrée en cours. */
export const FORGET_MS = 15 * 60_000;

const PHASES: Array<[string, string]> = [["plan", "Préparer le plan"], ["execute", "Exécuter"], ["verify", "Vérifier"], ["review", "Relecture croisée"], ["deliver", "Livrer"]];

function engineSteps(phase: string | null): Step[] {
  const at = PHASES.findIndex(([p]) => p === phase);
  if (at < 0) return [];
  return PHASES.map(([, label], i) => ({ label, state: i < at ? "done" : i === at ? "now" : "todo" }));
}

const ACTIVE_ENGINE = new Set(["planning", "executing", "reviewing", "delivering", "awaiting_plan_approval"]);
const ACTIVE_WORKFLOW = new Set(["running", "paused", "pending_approval"]);

export function parisTime(ms: number): string {
  const d = new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", hour: "numeric", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(ms));
  const get = (t: string): string => (d.find((p) => p.type === t) as Intl.DateTimeFormatPart).value;
  return `${Number(get("hour"))} h ${get("minute")}`;
}

/** Titre court pour une bulle (texte de l'utilisateur, jamais du modèle). */
export function shortTitle(s: string, max = 28): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

export interface Sources {
  connectors: ConnectorLite[] | null;
  agentic: AgenticLite[] | null;
  engine: EngineLite[] | null;
  workflows: WorkflowLite[] | null;
  day: DayLite | null;
  quotas: QuotaLite[] | null;
  live: LiveState;
  now: number;
  /** Projet choisi ; absent ou `null` : tous les projets. */
  project?: string | null;
  /** Conversation → projet, pour les discussions. */
  convProjects?: ConvProjects | null;
}

const PLACE_OF: Record<AgentStatus, Place> = { working: "desk", meeting: "meeting", waiting: "waiting", cooldown: "kitchen", idle: "desk", unknown: "desk" };

/** Ordre d'affichage : qui vous attend d'abord, puis la priorité de la spec 023 (A.3). */
const RANK: Record<AgentStatus, number> = { waiting: 0, cooldown: 1, meeting: 2, working: 3, idle: 4, unknown: 5 };

export function deriveBureau(src: Sources): BureauView {
  const { now, live } = src;
  const agentic = src.agentic ?? [];
  const byLook = new Map<string, Task[]>();
  const waitingFor = new Set<string>();
  const unattributed: Task[] = [];
  const keyOf = (id: string): string => lookFor(id) ?? id;
  const project = src.project ?? null;
  // Vue d'un projet : seuls les travaux que le serveur rattache à ce projet comptent.
  const inScope = (projects: string[]): boolean => project === null || projects.includes(project);
  // Un travail est posé chez chacune de ses IA (clé de personnage, sinon id du connecteur) ;
  // `waiting` : celles dont l'accord est attendu ; chez les autres, le travail est « en cours ».
  const add = (ids: string[], t: Task, waiting: string[]): void => {
    if (!inScope(t.projects ?? [])) return;
    if (!ids.length) { unattributed.push(t); return; }
    const waits = new Set(waiting.map(keyOf));
    for (const key of new Set(ids.map(keyOf))) {
      const own = t.status === "attend votre accord" && !waits.has(key) ? { ...t, status: "en cours" } : t;
      byLook.set(key, [...(byLook.get(key) ?? []), own]);
      if (waits.has(key)) waitingFor.add(key);
    }
  };

  const engine = (src.engine ?? []).filter((r) => ACTIVE_ENGINE.has(r.status));
  const piloted = new Set(engine.map((r) => r.agenticRunId));
  const steps = (r: AgenticLite): string => `${r.iterations} itération${r.iterations > 1 ? "s" : ""}, ${r.toolCalls} appel${r.toolCalls > 1 ? "s" : ""} d'outils`;

  // Runs agentiques : IA enregistrées par le serveur ; un run piloté par une mission est montré avec elle.
  for (const r of agentic) {
    if (r.status !== "running" && r.status !== "needs_confirm") continue;
    if (piloted.has(r.id)) continue;
    const waiting = r.status === "needs_confirm";
    add(r.agentIds, {
      id: `agentic:${r.id}`, surface: "agentic", title: r.goal || "Run agentique", status: waiting ? "attend votre accord" : "en cours",
      target: { nav: "agentic-runs" }, steps: [], detail: steps(r), ...taskCost(r.cost), cancelId: r.id, at: r.updatedAt, projects: r.projectId ? [r.projectId] : [],
    }, waiting ? r.agentIds : []);
  }
  // Missions : planificateurs, IA du run agentique et relecteurs, enregistrés par le serveur.
  for (const r of engine) {
    const run = agentic.find((a) => a.id === r.agenticRunId);
    const waiting = r.status === "awaiting_plan_approval" || (run !== undefined && run.status === "needs_confirm");
    const at = Math.max(r.updatedAt ?? 0, run && run.updatedAt ? run.updatedAt : 0);
    // Un run en pause : seule son IA attend l'accord, pas les planificateurs ni les relecteurs.
    add(r.agentIds, {
      id: `engine:${r.id}`, surface: "engine", title: r.goal || "Mission", status: waiting ? "attend votre accord" : "en cours",
      target: { nav: "engine-runs" }, steps: engineSteps(r.phase), detail: run ? steps(run) : null, ...taskCost(r.cost), cancelId: r.id, at: at || null, projects: r.projectId ? [r.projectId] : [],
    }, run && run.status === "needs_confirm" ? run.agentIds : waiting ? r.agentIds : []);
  }
  // Workflows : l'IA qui les a proposés, si connue (les étapes sont des outils).
  for (const w of src.workflows ?? []) {
    if (!ACTIVE_WORKFLOW.has(w.status)) continue;
    const waiting = w.status === "pending_approval" || (w.status === "paused" && w.awaitingConfirmation === true);
    add(w.agentIds, {
      id: `workflow:${w.id}`, surface: "workflow", title: w.title || "Workflow",
      status: waiting ? "attend votre accord" : w.status === "paused" ? "en pause" : "en cours",
      // Une étape suspendue avec confirmation vivante se valide dans la boîte de réception.
      target: w.status === "pending_approval" ? { nav: "proposals" } : waiting ? { nav: "inbox" } : null,
      steps: w.steps.map((label, i) => ({ label, state: i < w.current ? "done" : i === w.current ? "now" : "todo" })),
      detail: null, ...taskCost(w.cost), cancelId: w.status === "paused" ? w.id : null, at: null, projects: w.projectIds ?? [],
    }, waiting ? w.agentIds : []);
  }

  // Discussions vues sur le WebSocket.
  const meeting = new Map<string, { round: number; at: number; conv: string }>();
  const talking = new Map<string, { at: number; conv: string }>();
  const convProject = (conv: string): string[] => { const p = src.convProjects?.[conv]; return p ? [p] : []; };
  for (const [conv, c] of Object.entries(live.convs)) {
    if (now - c.at > FORGET_MS || !inScope(convProject(conv))) continue;
    const authors = Object.entries(c.authors);
    const many = authors.length > 1;
    for (const [author, sp] of authors) {
      const look = lookFor(author) ?? author;
      if (many) meeting.set(look, { round: sp.round, at: c.at, conv });
      else if (sp.active) talking.set(look, { at: sp.at, conv });
    }
  }

  const agents: AgentView[] = [];
  const offline: BureauView["offline"] = [];
  const seen = new Set<string>();
  const sourcesOk = src.agentic !== null && src.engine !== null;
  for (const c of src.connectors ?? []) {
    const look = lookFor(c.id);
    const key = look ?? c.id;
    if (seen.has(key)) continue;
    const quota = live.quotas[c.id] ?? (src.quotas ?? []).find((q) => q.id === c.id);
    const cdLive = live.cooldowns[c.id];
    const cooldown = [c.cooldownUntil, cdLive].filter((u): u is number => isNum(u) && u > now);
    const inCooldown = cooldown.length > 0 || (quota !== undefined && quota.full);
    if (!c.enabled || (!c.ready && c.checked && !inCooldown)) {
      if (!agents.some((a) => a.key === key) && !offline.some((o) => o.id === key)) offline.push({ id: key, name: look ? c.name.replace(/ \(API\)$/, "") : c.name, look });
      continue;
    }
    seen.add(key);
    const name = c.name.replace(/ \(API\)$/, "");
    const tasks = [...(byLook.get(key) ?? [])];
    const meet = meeting.get(key);
    const talk = talking.get(key);
    if (meet || talk) {
      const conv = (meet ?? talk) as { conv: string };
      tasks.push({
        id: `discussion:${conv.conv}`, surface: "discussion", title: meet ? `Discussion, tour ${meet.round}` : "Répond dans une discussion",
        status: "en cours", target: { nav: "chats", conversation_id: conv.conv }, steps: [], detail: null, costUsd: null, cancelId: null, at: null, projects: convProject(conv.conv),
      });
    }
    const resumeAt = cooldown.length ? Math.max(...cooldown) : quota && quota.full ? quota.resetsAt : null;
    let status: AgentStatus;
    if (waitingFor.has(key)) status = "waiting";
    // Vue d'un projet : une IA en pause sans travail de ce projet y reste au repos, à son poste.
    else if (inCooldown && (project === null || tasks.length > 0)) status = "cooldown";
    else if (meet) status = "meeting";
    else if (tasks.length) status = "working";
    else if (!c.checked || !sourcesOk) status = "unknown";
    else status = "idle";

    const first = tasks.find((t) => (status === "waiting" ? t.status === "attend votre accord" : true));
    const staleMin = (at: number): string | null => (now - at > STALE_MS ? `pas de nouvelles depuis ${Math.floor((now - at) / 60_000)} min` : null);
    let bubble: string, line: string;
    let stale = false;
    switch (status) {
      case "waiting":
        bubble = "en attente de votre accord";
        line = `${(first as Task).title} : attend votre accord`;
        break;
      case "cooldown":
        bubble = resumeAt ? `en pause, reprise à ${parisTime(resumeAt)}` : "en pause : limite atteinte";
        line = resumeAt ? `Limite atteinte, reprise à ${parisTime(resumeAt)}` : "Limite atteinte, heure de reprise inconnue";
        break;
      case "meeting": {
        const m = meet as { round: number; at: number };
        bubble = staleMin(m.at) ?? (m.round > 0 ? `tour ${m.round}` : "en réunion");
        line = m.round > 0 ? `Discussion en cours, tour ${m.round}` : "Discussion en cours";
        break;
      }
      case "working": {
        const t = first as Task;
        const at = t.surface === "discussion" ? (talk as { at: number }).at : t.at;
        stale = at !== null && staleMin(at) !== null;
        bubble = (at === null ? null : staleMin(at)) ?? (t.surface === "discussion" ? "répond" : shortTitle(t.title));
        line = t.title;
        break;
      }
      case "idle":
        // Aucun travail réel : assise à son poste, écran éteint (décision D4) ; seules les tâches que boby suit sont connues.
        bubble = "au repos";
        line = project === null ? "Au repos, prête pour une demande" : "Au repos dans ce projet";
        break;
      default:
        bubble = "état inconnu";
        line = "État inconnu : aucune donnée fiable pour le moment";
    }
    agents.push({ key, look, name, connectorId: c.id, status, place: PLACE_OF[status], bubble, line, tasks, resumeAt, stale });
  }
  agents.sort((a, b) => RANK[a.status] - RANK[b.status] || a.name.localeCompare(b.name, "fr"));
  // Travail actif d'une IA absente du bureau (non connectée, désactivée) : montré quand même,
  // une seule fois, s'il n'est chez aucune IA présente.
  const shown = new Set(agents.flatMap((a) => a.tasks.map((t) => t.id)));
  for (const [key, tasks] of byLook) {
    if (seen.has(key)) continue;
    for (const t of tasks) if (!shown.has(t.id)) { shown.add(t.id); unattributed.push(t); }
  }
  // Demandes à valider déjà montrées par leur travail : comptées une seule fois (un travail à
  // plusieurs IA aussi), depuis le total non plafonné de « À valider » (sa liste s'arrête à 20).
  const shownWaiting = new Set([...agents.flatMap((a) => a.tasks), ...unattributed].filter((t) => t.status === "attend votre accord").map((t) => t.id)).size;
  const pendingTotal = src.day?.total ?? null;
  // Les demandes à valider ne disent pas leur projet : comptées seulement dans « Tous ».
  const pendingOther = project === null ? Math.max(0, (pendingTotal ?? 0) - shownWaiting) : 0;
  let waitingHere = shownWaiting, waitingElsewhere = 0, waitingUnknown = 0;
  if (project !== null) {
    const all = deriveBureau({ ...src, project: null });
    const waits = [...new Map([...all.agents.flatMap(a => a.tasks), ...all.unattributed]
      .filter(t => t.status === "attend votre accord").map(t => [t.id, t])).values()];
    waitingElsewhere = waits.filter(t => t.projects?.length && !t.projects.includes(project)).length;
    waitingUnknown = waits.filter(t => !t.projects?.length).length;
    // Les runs et workflows sont déjà comptés ; les autres demandes suivent leur conversation connue.
    if (sourcesOk && src.workflows !== null) {
      const extra = Object.entries(src.day?.conversations ?? {}).filter(([id]) => !/^(agentic_run|engine_plan|workflow):/.test(id))
        .flatMap(([, conv]) => src.convProjects?.[conv] ? [src.convProjects[conv]] : []);
      waitingHere += extra.filter(p => p === project).length;
      waitingElsewhere += extra.filter(p => p !== project).length;
      waitingUnknown += Math.max(0, all.pendingOther - extra.length);
    }
  }
  return { known: src.connectors !== null, agents, offline: offline.filter((o) => !seen.has(o.id)), unattributed, pendingOther, pendingTotal, waitingElsewhere, waitingHere, waitingUnknown,
    tasksKnown: sourcesOk && src.workflows !== null && (project === null || (src.convProjects ?? null) !== null) };
}
