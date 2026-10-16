// Accueil en tableau de bord : logique pure et chargement des données, sans JSX.
// Sources réelles uniquement :
//   - tâches en cours : runs agentiques (running, needs_confirm), missions
//     (`/api/engine/runs?scope=active`), workflows (running, paused,
//     pending_approval) et exécutions de routines `running` ;
//   - projets : `/api/projects?scope=active` puis `/api/projects/lifecycle/:id` ;
//   - crédits : `/api/usage/quotas` (format de la PR #247) ;
//   - fini cette nuit : `/api/day` → `today` ;
//   - routines prévues aujourd'hui : `nextRunAt` de `/api/routines` ;
//   - dépenses sur 7 jours : `/api/usage/costs`.
// Jamais de chiffre inventé : un coût, un avancement ou un solde inconnu vaut
// `null`. Jours et heures affichés : Europe/Paris.
import type { Routine, RoutineRun } from "./api.ts";
import type { Day, DayTarget } from "./my_day.ts";
import { parseAgentBudget, parseSevenDayUsage } from "./pricing.ts";
import { isTestProjectName } from "./test_projects.ts";

// --- Typographie et nombres -------------------------------------------------

/** Espace insécable (avant : ; ? ! %, entre un nombre et son unité). */
export const NBSP = "\u00A0";
/** Espace fine insécable (séparateur de milliers). */
export const NNBSP = "\u202F";

/** Typographie française d'un texte : espaces insécables, apostrophe courbe. Idempotente. */
export function typo(s: string): string {
  return s
    .replace(/(\p{L})'(\p{L})/gu, "$1’$2")
    .replace(/[ \u202F]+([:;?!%»])/g, `${NBSP}$1`)
    .replace(/«[ \u202F]+/g, `«${NBSP}`)
    .replace(/(\d)[ \u202F](h|min|j|\$|€|£)(?![\p{L}\d])/gu, `$1${NBSP}$2`)
    .replace(/(\d\u00A0h) (\d{2})(?!\d)/g, `$1${NBSP}$2`);
}

/** Nombre à la française : « 1 410 », « 3,20 », « −2,00 ». */
export function formatNumber(n: number, decimals = 0): string {
  const fixed = Math.abs(n).toFixed(decimals);
  const [int, dec] = fixed.split(".");
  const sign = n < 0 && Number(fixed) !== 0 ? "−" : "";
  return `${sign}${int!.replace(/\B(?=(\d{3})+(?!\d))/g, NNBSP)}${dec ? `,${dec}` : ""}`;
}

const CURRENCY: Record<string, string> = { USD: "$", EUR: "€", GBP: "£" };

/** Montant dans sa devise (jamais convertie) ; un montant positif ne s'affiche jamais « 0,00 ». */
export function formatMoney(amount: number, currency = "USD"): string {
  const unit = CURRENCY[currency] ?? currency;
  if (amount > 0 && amount < 0.005) return `moins de 0,01${NBSP}${unit}`;
  return `${formatNumber(amount, 2)}${NBSP}${unit}`;
}

/** Pourcentage arrondi ; un reste non nul ne s'affiche jamais « 0 % ». */
export function formatPct(pct: number): string {
  if (pct > 0 && pct < 0.5) return `moins de 1${NBSP}%`;
  return `${formatNumber(Math.round(pct))}${NBSP}%`;
}

const plural = (n: number, one: string, many: string): string => `${formatNumber(n)} ${n >= 2 ? many : one}`;

/** Durée écoulée : « 6 min », « 1 h », « 2 j ». */
export function formatDuration(ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (min < 1) return `moins d’1${NBSP}min`;
  if (min < 60) return `${min}${NBSP}min`;
  if (min < 1440) return `${Math.floor(min / 60)}${NBSP}h`;
  return `${Math.floor(min / 1440)}${NBSP}j`;
}

// --- Heure de Paris ---------------------------------------------------------

const PARIS = new Intl.DateTimeFormat("en-US", {
  timeZone: "Europe/Paris", hourCycle: "h23",
  year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric",
});
interface Wall { y: number; m: number; d: number; h: number; min: number }

function paris(ms: number): Wall {
  const p: Record<string, number> = {};
  for (const part of PARIS.formatToParts(ms)) if (part.type !== "literal") p[part.type] = Number(part.value);
  return { y: p.year!, m: p.month!, d: p.day!, h: p.hour!, min: p.minute! };
}

/** Instant UTC d'une heure murale de Paris (jour hors bornes accepté : d + 1, d − 1). */
export function parisToUtc(y: number, m: number, d: number, h = 0, min = 0): number {
  const wall = Date.UTC(y, m - 1, d, h, min);
  const offset = (t: number): number => {
    const w = paris(t);
    return Date.UTC(w.y, w.m - 1, w.d, w.h, w.min) - t;
  };
  return wall - offset(wall - offset(wall));
}

/** Début et fin (exclue) du jour de Paris qui contient `now` : 23, 24 ou 25 h. */
export function parisDay(now: number): { start: number; end: number } {
  const w = paris(now);
  return { start: parisToUtc(w.y, w.m, w.d), end: parisToUtc(w.y, w.m, w.d + 1) };
}

/** « 8 h », « 14 h 30 », heure de Paris. */
export function parisTimeLabel(ms: number): string {
  const w = paris(ms);
  return w.min === 0 ? `${w.h}${NBSP}h` : `${w.h}${NBSP}h${NBSP}${String(w.min).padStart(2, "0")}`;
}

const WEEKDAYS = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];
const WEEKDAYS_SHORT = ["dim.", "lun.", "mar.", "mer.", "jeu.", "ven.", "sam."];
const MONTHS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
const MONTHS_SHORT = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];
const dayNumber = (w: Wall): number => Date.UTC(w.y, w.m - 1, w.d) / 86_400_000;

/** Échéance relative au jour de Paris : « à 19 h », « demain à 9 h », « jeudi à 20 h », « le 3 novembre à 9 h ». */
export function whenLabel(ms: number, now: number): string {
  const at = paris(ms);
  const diff = dayNumber(at) - dayNumber(paris(now));
  const time = parisTimeLabel(ms);
  if (diff === 0) return `à ${time}`;
  if (diff === 1) return `demain à ${time}`;
  if (diff > 1 && diff < 7) return `${WEEKDAYS[new Date(Date.UTC(at.y, at.m - 1, at.d)).getUTCDay()]} à ${time}`;
  return `le ${at.d === 1 ? "1er" : at.d} ${MONTHS[at.m - 1]} à ${time}`;
}

// --- IA ---------------------------------------------------------------------

const FAMILIES: Array<[RegExp, string]> = [
  [/deepseek/, "deepseek"],
  [/claude|anthropic|opus|sonnet|haiku/, "claude"],
  [/codex|openai|gpt/, "codex"],
  [/gemini|google/, "gemini"],
  [/kimi|moonshot/, "kimi"],
  [/grok|x-ai/, "grok"],
  [/glm|z-ai|zhipu/, "glm"],
  [/qwen/, "qwen"],
  [/mistral/, "mistral"],
  [/minimax/, "minimax"],
  [/llama/, "llama"],
];

/** Famille d'IA (clé d'avatar) d'un connecteur ou d'un modèle ; null si inconnue ou simulation. */
export function aiFamily(idOrModel: string): string | null {
  const s = idOrModel.toLowerCase();
  if (s === "boby-local") return "locale";
  if (s.startsWith("simulation")) return null;
  return FAMILIES.find(([re]) => re.test(s))?.[1] ?? null;
}

const families = (ids: readonly string[]): string[] =>
  [...new Set(ids.map(aiFamily).filter((f): f is string => f !== null))];

// --- Tâches en cours --------------------------------------------------------

export interface AgenticRunInput {
  id: string; goal: string; model: string; status: string;
  iterations: number; tool_calls: number;
  created_at: string; updated_at: string; conversation_id?: string;
  cost_usd?: unknown; cost_kind?: unknown;
  /** IA du registre enregistrées par le serveur (vide : sans IA identifiée). */
  agent_ids: string[];
}
export interface MissionInput {
  id: string; goal: string; status: string; phase: string | null;
  project_id: string | null; project_name: string | null; agentic_run_id: string | null;
  conversation_id: string; created_at: string; updated_at: string;
  cost_usd?: unknown; cost_kind?: unknown;
  agent_ids: string[];
}
export interface WorkflowInput {
  id: string; title: string; goal: string; status: string;
  current_step: number; dag: Array<{ index?: number; description?: string }>;
  cost_usd: number; cost_kind?: unknown; confirm_id: string | null;
  created_at: string; started_at: string | null;
  agent_ids: string[];
}
export interface TaskSources {
  agentic?: AgenticRunInput[] | null;
  missions?: MissionInput[] | null;
  workflows?: WorkflowInput[] | null;
  routines?: Array<{ routine: Routine; runs: RoutineRun[] }> | null;
  /** Projet propriétaire d'un workflow (dernier workflow d'un projet, lu par lifecycle). */
  workflowProjects?: ReadonlyMap<string, { id: string; name: string }>;
}

export type TaskState = "running" | "wait" | "paused" | "error";
export type TaskKind = "agentic" | "mission" | "workflow" | "routine";
/** Écran à ouvrir : `workflows` n'a pas encore d'écran, l'interface décidera. */
export type DashNav = "agentic-runs" | "engine-runs" | "proposals" | "workflows" | "routines" | "projects";
export interface DashTask {
  id: string;
  kind: TaskKind;
  title: string;
  project?: string;
  project_id?: string;
  ais: string[];
  state: TaskState;
  /** `pct` null : pas de total connu (boucle agentique). */
  step?: { label: string; pct: number | null };
  since_ms: number;
  /** null : coût non mesuré par le serveur. */
  cost_usd: number | null;
  /** Coût estimé (et non réel) : à dire à l'affichage. */
  cost_estimated?: boolean;
  open: { nav: DashNav; id: string; conversation_id?: string };
}

/** Texte d’affichage : espaces normalisés, typographie, au plus 140 signes. */
const TITLE_MAX = 140;
export function clean(text: string | null | undefined, fallback: string): string {
  const t = (text ?? "").replace(/\s+/g, " ").trim() || fallback;
  return typo(t.length > TITLE_MAX ? `${t.slice(0, TITLE_MAX - 1)}…` : t);
}

export const PHASES = ["plan", "execute", "verify", "review", "deliver"] as const;
export const PHASE_LABEL: Record<(typeof PHASES)[number], string> = {
  plan: "planification", execute: "exécution", verify: "vérification", review: "relecture", deliver: "livraison",
};
export const phaseIndex = (phase: string | null): number => PHASES.indexOf(phase as (typeof PHASES)[number]);
const missionStep = (i: number): NonNullable<DashTask["step"]> =>
  ({ label: `${PHASE_LABEL[PHASES[i]!]}, étape ${i + 1} sur ${PHASES.length}`, pct: Math.round((i / PHASES.length) * 100) });

const elapsed = (iso: string, now: number): number => {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? Math.max(0, now - t) : 0;
};

/** Coût mesuré par le serveur (montant et nature `real` ou `estimated`) ; sinon null, 0 non qualifié compris. */
export function measuredCost(usd: unknown, kind: unknown): { usd: number; estimated: boolean } | null {
  return num(usd) && usd >= 0 && (kind === "real" || kind === "estimated") ? { usd, estimated: kind === "estimated" } : null;
}
/** Champs de coût d'une tâche. */
function taskCost(usd: unknown, kind: unknown): Pick<DashTask, "cost_usd" | "cost_estimated"> {
  const c = measuredCost(usd, kind);
  return c ? { cost_usd: c.usd, cost_estimated: c.estimated } : { cost_usd: null };
}
/** « 0,42 $ », « 0,42 $ estimé ». */
export const costLabel = (usd: number, estimated?: boolean): string => `${formatMoney(usd)}${estimated ? " estimé" : ""}`;

/** Index d'une étape du DAG : explicite (les propositions numérotent depuis 1), sinon sa position. */
export const stepIndex = (d: { index?: number }, i: number): number => (typeof d.index === "number" ? d.index : i);
/** `current_step` est l'index de la prochaine étape : les étapes d'index inférieur sont faites. */
const doneSteps = (wf: WorkflowInput): number => wf.dag.filter((d, i) => stepIndex(d, i) < wf.current_step).length;

function workflowStep(wf: WorkflowInput): DashTask["step"] {
  const total = wf.dag.length;
  if (total === 0) return undefined;
  const done = doneSteps(wf);
  return { label: `étape ${Math.min(done + 1, total)} sur ${total}`, pct: Math.round((done / total) * 100) };
}

const STATE_ORDER: Record<TaskState, number> = { wait: 0, paused: 1, error: 2, running: 3 };
/** Ce qui demande une action de l'utilisateur : accord, recharge, erreur. */
export const needsYou = (state: TaskState): boolean => state !== "running";

export function buildTasks(src: TaskSources, now: number): DashTask[] {
  const out: DashTask[] = [];
  const agentic = src.agentic ?? [];
  const byRun = new Map(agentic.map((r) => [r.id, r]));
  const owned = new Set<string>();

  for (const m of src.missions ?? []) {
    const run = m.agentic_run_id ? byRun.get(m.agentic_run_id) : undefined;
    if (m.agentic_run_id) owned.add(m.agentic_run_id);
    // Le run agentique d'une mission n'a pas de ligne à lui : s'il attend un accord, c'est la mission qui attend.
    const runWaits = run?.status === "needs_confirm";
    const wait = runWaits || m.status === "awaiting_plan_approval";
    const i = phaseIndex(m.phase);
    out.push({
      id: `mission:${m.id}`, kind: "mission", title: clean(m.goal, "Mission"),
      ...(m.project_id ? { project_id: m.project_id, project: clean(m.project_name, "Projet") } : {}),
      ais: m.agent_ids,
      state: wait ? "wait" : "running",
      ...(wait || i < 0 ? {} : { step: missionStep(i) }),
      since_ms: elapsed(runWaits ? run.updated_at : wait ? m.updated_at : m.created_at, now),
      ...taskCost(m.cost_usd, m.cost_kind),
      open: runWaits
        ? { nav: "agentic-runs", id: run.id, conversation_id: m.conversation_id }
        : { nav: "engine-runs", id: m.id, conversation_id: m.conversation_id },
    });
  }

  for (const r of agentic) {
    if (owned.has(r.id) || (r.status !== "running" && r.status !== "needs_confirm")) continue;
    const wait = r.status === "needs_confirm";
    out.push({
      id: `agentic:${r.id}`, kind: "agentic", title: clean(r.goal, "Run agentique"),
      ais: r.agent_ids,
      state: wait ? "wait" : "running",
      ...(wait ? {} : { step: { label: `${plural(r.iterations, "itération", "itérations")}, ${plural(r.tool_calls, "appel d’outil", "appels d’outils")}`, pct: null } }),
      since_ms: elapsed(wait ? r.updated_at : r.created_at, now),
      ...taskCost(r.cost_usd, r.cost_kind),
      // Un run lancé seul porte un identifiant synthétique « agentic:… » : aucune conversation à ouvrir.
      open: { nav: "agentic-runs", id: r.id, ...(r.conversation_id && !r.conversation_id.startsWith("agentic:") ? { conversation_id: r.conversation_id } : {}) },
    });
  }

  for (const wf of src.workflows ?? []) {
    let state: TaskState;
    if (wf.status === "running") state = "running";
    else if (wf.status === "pending_approval") state = "wait";
    else if (wf.status === "paused") state = wf.confirm_id ? "wait" : "paused";
    else continue;
    const project = src.workflowProjects?.get(wf.id);
    const step = wf.status === "pending_approval" ? undefined : workflowStep(wf);
    out.push({
      id: `workflow:${wf.id}`, kind: "workflow", title: clean(wf.title || wf.goal, "Workflow"),
      ...(project ? { project_id: project.id, project: clean(project.name, "Projet") } : {}),
      ais: wf.agent_ids,
      state,
      ...(step ? { step } : {}),
      since_ms: elapsed(wf.started_at ?? wf.created_at, now),
      ...taskCost(wf.cost_usd, wf.cost_kind),
      open: { nav: wf.status === "pending_approval" ? "proposals" : "workflows", id: wf.id },
    });
  }

  for (const { routine, runs } of src.routines ?? []) {
    for (const run of runs) {
      if (run.status !== "running") continue;
      out.push({
        id: `routine:${run.id}`, kind: "routine", title: clean(routine.name, "Routine"),
        ais: routine.action.kind === "council_prompt" ? families(routine.action.agents) : [],
        state: "running",
        since_ms: elapsed(run.startedAt, now),
        ...taskCost(run.costUsd, run.costKind),
        open: { nav: "routines", id: routine.id },
      });
    }
  }

  return out.sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || b.since_ms - a.since_ms || a.id.localeCompare(b.id));
}

export type TaskFilter = "all" | "running" | "mine";
export const TASK_FILTERS: ReadonlyArray<{ id: TaskFilter; label: string }> = [
  { id: "all", label: "Tout" },
  { id: "running", label: "En cours" },
  { id: "mine", label: "M’attend" },
];

export function filterTasks(tasks: readonly DashTask[], filter: TaskFilter): DashTask[] {
  if (filter === "all") return [...tasks];
  return tasks.filter((t) => needsYou(t.state) === (filter === "mine"));
}

export function filterCounts(tasks: readonly DashTask[]): Record<TaskFilter, number> {
  const mine = tasks.filter((t) => needsYou(t.state)).length;
  return { all: tasks.length, running: tasks.length - mine, mine };
}

/** Libellé d'état d'une tâche qui attend (la colonne « étape » d'une tâche en cours). */
export function taskStateLabel(t: DashTask): string {
  // Une demande restée sans réponse depuis plus de 30 jours est presque sûrement périmée : on le dit.
  if (t.state === "wait") return t.since_ms > 30 * 86_400_000 ? "attend votre accord depuis longtemps : à refuser ou renouveler" : "attend votre accord";
  if (t.state === "paused") return "en pause";
  if (t.state === "error") return "en erreur";
  return t.step?.label ?? "en cours";
}

// --- Projets ----------------------------------------------------------------

export const PROJECTS_LIMIT = 8;
export interface ProjectInput { id: string; name: string }
export interface LifecycleInput {
  last_workflow: WorkflowInput | null;
  latest_mission: { id: string; status: string; phase: string | null } | null;
  /** Coûts mesurés des missions et workflows du projet (serveur). */
  spent_usd?: unknown; spent_kind?: unknown;
}
export interface DashProject {
  id: string;
  name: string;
  /** null : avancement inconnu (ni workflow ni mission lisible). */
  progress: { done: number; total: number } | null;
  /** null : tâches non lues (source illisible ou incomplète), pas « aucune ». */
  running: number | null;
  waiting: number | null;
  next: string | null;
  /** Somme des coûts mesurés des missions et workflows du projet ; null si aucun n'est mesuré. */
  spent_usd: number | null;
  /** Une partie de cette somme est estimée. */
  spent_estimated: boolean;
  /** État de la dernière mission du projet, pour le détail déplié ; null sans mission. */
  last_mission: string | null;
}

const ACTIVE_WORKFLOW = new Set(["planned", "running", "paused", "pending_approval"]);
const MISSION_STATUS: Record<string, string> = {
  created: "créée", planning: "planification", awaiting_plan_approval: "plan à valider", executing: "exécution",
  reviewing: "relecture", delivering: "livraison", done: "terminée", aborted: "arrêtée", error: "en erreur",
  interrupted: "interrompue",
};

/** « Dernière mission : exécution » ; un statut inconnu est montré tel quel. */
export function lastMissionLabel(lc: LifecycleInput | null): string | null {
  const m = lc?.latest_mission;
  return m ? typo(`Dernière mission : ${MISSION_STATUS[m.status] ?? m.status}`) : null;
}

function projectProgress(lc: LifecycleInput | null): DashProject["progress"] {
  const wf = lc?.last_workflow;
  if (wf && wf.dag.length > 0) {
    const total = wf.dag.length;
    return { done: wf.status === "done" ? total : doneSteps(wf), total };
  }
  const m = lc?.latest_mission;
  if (m?.status === "done") return { done: PHASES.length, total: PHASES.length };
  const i = m ? phaseIndex(m.phase) : -1;
  return i < 0 ? null : { done: i, total: PHASES.length };
}

function projectNext(lc: LifecycleInput | null): string | null {
  const wf = lc?.last_workflow;
  if (wf && ACTIVE_WORKFLOW.has(wf.status)) {
    const step = wf.dag.find((d, i) => stepIndex(d, i) >= wf.current_step)?.description;
    if (step?.trim()) return clean(step, "");
  }
  return lc?.latest_mission?.status === "awaiting_plan_approval" ? "Plan de mission à valider" : null;
}

export function buildProjects(
  projects: readonly ProjectInput[],
  lifecycles: ReadonlyMap<string, LifecycleInput | null>,
  tasks: readonly DashTask[] | null,
  limit = PROJECTS_LIMIT,
): { items: DashProject[]; total: number } {
  const items = projects.slice(0, limit).map((p): DashProject => {
    const lc = lifecycles.get(p.id) ?? null;
    const mine = tasks ? tasks.filter((t) => t.project_id === p.id) : null;
    const spent = measuredCost(lc?.spent_usd, lc?.spent_kind);
    return {
      id: p.id,
      name: clean(p.name, "Projet"),
      progress: projectProgress(lc),
      running: mine ? mine.filter((t) => !needsYou(t.state)).length : null,
      waiting: mine ? mine.filter((t) => needsYou(t.state)).length : null,
      next: projectNext(lc),
      spent_usd: spent ? spent.usd : null,
      spent_estimated: spent?.estimated === true,
      last_mission: lastMissionLabel(lc),
    };
  });
  return { items, total: projects.length };
}

export const progressLabel = (p: DashProject): string =>
  p.progress ? `${formatNumber(p.progress.done)} sur ${formatNumber(p.progress.total)}` : "avancement inconnu";

export function projectTasksLabel(p: DashProject): string {
  if (p.running === null || p.waiting === null) return "tâches non lues";
  const parts = [
    p.running > 0 ? `${formatNumber(p.running)} en cours` : "",
    p.waiting > 0 ? plural(p.waiting, "vous attend", "vous attendent") : "",
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(", ") : "aucune tâche";
}

export const spentLabel = (usd: number | null): string => (usd === null ? "non suivi" : formatMoney(usd));

// --- Crédits et abonnements -------------------------------------------------

export interface QuotaWindowInput { label: string; used_pct: number; resets_at: string | null }
export interface ProviderQuotaInput {
  id: string;
  name: string;
  mode: "abonnement" | "cle_api" | "locale";
  plan?: string;
  windows: QuotaWindowInput[];
  balance?: { amount: number; currency: string };
  spent_today_usd: number | null;
  spent_month_usd: number | null;
  cap_month_usd?: number;
  source: "releve" | "compte" | "inconnu";
  read_at: string | null;
  detail?: string;
}
export interface UsageQuotasInput {
  ok: true;
  providers: ProviderQuotaInput[];
  today: { spent_usd: number; limit_usd: number | null; limit_spent_usd: number };
  month: { spent_usd: number; budget_usd?: number };
}
export type CreditLevel = "ok" | "bas" | "vide" | "inconnu";
export interface CreditRow {
  id: string;
  /** Clé d'avatar (voir `aiFamily`). */
  ai: string | null;
  name: string;
  plan: string;
  value_label: string;
  /** Reste en %, null sans référence (solde sans plafond, dépense comptée, IA locale). */
  pct: number | null;
  level: CreditLevel;
  line: string;
  detail_lines: string[];
  source_label: string;
  action?: "Recharger" | "Connecter";
}

/** Seuil « bas » : moins de 20 % restant. */
export const LOW_PCT = 20;
/** Messages fixes de usage/quotas.ts reconnus ici. */
const INSUFFICIENT = "Solde insuffisant pour appeler l'API.";
const NOT_CONNECTED = /n'est pas connecté/;

const levelOf = (pct: number): CreditLevel => (pct <= 0 ? "vide" : pct < LOW_PCT ? "bas" : "ok");
const remaining = (w: QuotaWindowInput): number => Math.min(100, Math.max(0, 100 - w.used_pct));
const capitalize = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** Libellés de fenêtre de usage/quotas.ts : « Session de 5 h », « Semaine (…) », « Fenêtre en cours », « 7 j ». */
function windowPhrase(label: string): string {
  if (label.startsWith("Semaine")) return `cette semaine${label.slice("Semaine".length)}`;
  if (/^(Session|Fenêtre)/.test(label)) return `sur la ${label.charAt(0).toLowerCase()}${label.slice(1)}`;
  return /^\d/.test(label) ? `sur ${label}` : `(${label})`;
}

function resetPhrase(w: QuotaWindowInput, now: number): string {
  const t = Date.parse(w.resets_at ?? "");
  return Number.isFinite(t) ? `, remise à zéro ${whenLabel(t, now)}` : "";
}

function planLabel(p: ProviderQuotaInput): string {
  if (p.mode === "locale") return "modèle local";
  if (p.mode === "cle_api") return "clé API";
  if (!p.plan) return "abonnement";
  const plan = capitalize(p.plan.replace(/_/g, " "));
  return `abonnement ${p.id === "codex" ? `ChatGPT ${plan}` : p.id === "claude" ? `Claude ${plan}` : plan}`;
}

function sourceLabel(p: ProviderQuotaInput, now: number): string {
  if (p.mode === "locale") return "aucun quota à relever";
  if (p.source === "compte") return "compté par boby";
  const t = Date.parse(p.read_at ?? "");
  if (p.source === "inconnu" || !Number.isFinite(t)) return "aucun relevé";
  return now - t < 60_000 ? "relevé à l’instant" : `relevé il y a ${formatDuration(now - t)}`;
}

type RowCore = Pick<CreditRow, "value_label" | "pct" | "level" | "line" | "detail_lines">;

function windowsCore(p: ProviderQuotaInput, now: number): RowCore {
  const primary = p.windows.reduce((a, b) => (remaining(b) < remaining(a) ? b : a));
  const pct = remaining(primary);
  const level = levelOf(pct);
  const others = p.windows.filter((w) => w !== primary).map((w) =>
    `${w.label} : ${remaining(w) <= 0 ? "épuisé" : `${formatPct(remaining(w))} restant`}${resetPhrase(w, now)}`);
  return {
    value_label: level === "vide" ? "Épuisé" : formatPct(pct),
    pct,
    level,
    line: `${level === "vide" ? "quota épuisé" : "restant"} ${windowPhrase(primary.label)}${resetPhrase(primary, now)}`,
    detail_lines: others,
  };
}

function balanceCore(p: ProviderQuotaInput, balance: { amount: number; currency: string }): RowCore {
  const cap = balance.currency === "USD" && p.cap_month_usd && p.cap_month_usd > 0 ? p.cap_month_usd : null;
  const pct = cap === null ? null : Math.min(100, Math.max(0, (balance.amount / cap) * 100));
  const level: CreditLevel = balance.amount <= 0 || p.detail === INSUFFICIENT ? "vide" : pct === null ? "ok" : levelOf(pct);
  let line = "de crédit restant";
  if (level === "vide") line = "crédit épuisé, rechargez pour continuer";
  else if (cap !== null) line = `restants sur votre plafond de ${formatMoney(cap)} ce mois`;
  return {
    value_label: balance.amount <= 0 ? "Épuisé" : formatMoney(balance.amount, balance.currency),
    pct,
    level,
    line,
    detail_lines: [],
  };
}

/** Une IA de `/api/usage/quotas` en ligne d'affichage, sans aucun chiffre ajouté. */
export function creditRow(p: ProviderQuotaInput, now: number): CreditRow {
  let core: RowCore;
  if (p.mode === "locale") {
    core = { value_label: "Illimitée", pct: null, level: "ok", line: "gratuite, sans limite", detail_lines: [] };
  } else if (p.windows.length > 0) {
    core = windowsCore(p, now);
  } else if (p.balance) {
    core = balanceCore(p, p.balance);
  } else if (p.source === "compte") {
    core = {
      value_label: p.spent_month_usd === null ? "—" : formatMoney(p.spent_month_usd),
      pct: null,
      level: "inconnu",
      line: "dépense estimée ce mois, comptée par boby",
      detail_lines: p.spent_today_usd === null ? [] : [`Aujourd’hui : ${formatMoney(p.spent_today_usd)}`],
    };
  } else {
    core = {
      value_label: "—", pct: null, level: "inconnu",
      line: p.detail ? "relevé impossible pour le moment" : "solde non relevé par boby",
      detail_lines: [],
    };
  }
  if (p.detail && p.mode !== "locale") core.detail_lines.push(p.detail);
  let action: CreditRow["action"];
  if (p.detail && NOT_CONNECTED.test(p.detail)) action = "Connecter";
  else if (p.mode === "cle_api" && (core.level === "vide" || core.level === "bas")) action = "Recharger";
  return {
    id: p.id,
    ai: aiFamily(p.id),
    name: typo(p.name),
    plan: typo(planLabel(p)),
    value_label: typo(core.value_label),
    pct: core.pct,
    level: core.level,
    line: typo(core.line),
    detail_lines: core.detail_lines.map(typo),
    source_label: typo(sourceLabel(p, now)),
    ...(action ? { action } : {}),
  };
}

export const creditRows = (q: UsageQuotasInput, now: number): CreditRow[] => q.providers.map((p) => creditRow(p, now));

export interface CreditSummary { month_label: string; today_label: string; cap_label: string | null }

/** Totaux comptés par boby : mois et jour de Paris ; le plafond quotidien, lui, borne le jour UTC. */
export function creditSummary(q: UsageQuotasInput, now: number): CreditSummary {
  const budget = q.month.budget_usd;
  const nextUtcDay = Math.floor(now / 86_400_000 + 1) * 86_400_000;
  return {
    month_label: typo(`Ce mois : ${formatMoney(q.month.spent_usd)} comptés par boby${budget ? ` sur votre budget de ${formatMoney(budget)}` : ""}`),
    today_label: typo(`Aujourd’hui : ${formatMoney(q.today.spent_usd)}`),
    cap_label: q.today.limit_usd === null
      ? null
      : typo(`Plafond quotidien : ${formatMoney(q.today.limit_spent_usd)} sur ${formatMoney(q.today.limit_usd)}, remis à zéro ${whenLabel(nextUtcDay, now)}`),
  };
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const numOrNull = (v: unknown): boolean => v === null || num(v);
const strOrNull = (v: unknown): boolean => v === null || typeof v === "string";
const isWindow = (w: unknown): boolean => isObj(w) && typeof w.label === "string" && num(w.used_pct) && strOrNull(w.resets_at);
const MODES = new Set(["abonnement", "cle_api", "locale"]);
const SOURCES = new Set(["releve", "compte", "inconnu"]);
/** Fournisseur de `/api/usage/quotas` ou d'un `quota.update` WebSocket, validé champ par champ. */
export function isProviderQuota(p: unknown): p is ProviderQuotaInput {
  return isObj(p) && typeof p.id === "string" && typeof p.name === "string" && MODES.has(p.mode as string)
    && Array.isArray(p.windows) && p.windows.every(isWindow) && numOrNull(p.spent_today_usd) && numOrNull(p.spent_month_usd)
    && SOURCES.has(p.source as string) && strOrNull(p.read_at)
    && (p.balance === undefined || (isObj(p.balance) && num(p.balance.amount) && typeof p.balance.currency === "string"))
    && (p.plan === undefined || typeof p.plan === "string") && (p.cap_month_usd === undefined || num(p.cap_month_usd))
    && (p.detail === undefined || typeof p.detail === "string");
}

/** Réponse de `/api/usage/quotas` validée champ par champ ; null si erreur ou format inattendu, IA mal formées écartées. */
export function parseUsageQuotas(raw: unknown): UsageQuotasInput | null {
  if (!isObj(raw) || raw.ok !== true || !Array.isArray(raw.providers) || !isObj(raw.today) || !isObj(raw.month)) return null;
  const { today, month } = raw;
  if (!num(today.spent_usd) || !numOrNull(today.limit_usd) || !num(today.limit_spent_usd)) return null;
  if (!num(month.spent_usd) || (month.budget_usd !== undefined && !num(month.budget_usd))) return null;
  return { ...(raw as unknown as UsageQuotasInput), providers: raw.providers.filter(isProviderQuota) };
}

/** Événement WebSocket `quota.update` : remplace (ou ajoute) l'IA concernée. */
export function applyQuotaUpdate(q: UsageQuotasInput, provider: ProviderQuotaInput): UsageQuotasInput {
  const known = q.providers.some((p) => p.id === provider.id);
  return {
    ...q,
    providers: known ? q.providers.map((p) => (p.id === provider.id ? provider : p)) : [...q.providers, provider],
  };
}

// --- Fini cette nuit ---------------------------------------------------------

const FINISHED = new Set(["done", "ok", "DONE"]);
export interface NightItem { id: string; title: string; at_ms: number; time_label: string; target: DayTarget }
export interface Overnight {
  since_ms: number;
  items: NightItem[];
  /** Liste peut-être incomplète : `/api/day` plafonne à 20 éléments et à 24 h. */
  partial: boolean;
}

/** 20 h la veille, heure de Paris. */
export function overnightStart(now: number): number {
  const w = paris(now);
  return parisToUtc(w.y, w.m, w.d - 1, 20);
}

export function finishedOvernight(day: Day, now: number): Overnight {
  const since = overnightStart(now);
  const items = day.today.items
    .filter((i) => FINISHED.has(i.status))
    .map((i) => ({ i, at: Date.parse(i.at) }))
    .filter(({ at }) => at >= since && at <= now)
    .sort((a, b) => b.at - a.at)
    .map(({ i, at }): NightItem => ({ id: i.id, title: clean(i.title, "Tâche"), at_ms: at, time_label: parisTimeLabel(at), target: i.target }));
  return {
    since_ms: since,
    items,
    partial: day.today.total > day.today.items.length || since < now - 24 * 3600_000,
  };
}

// --- Routines prévues aujourd'hui -------------------------------------------

export interface TodayRoutine { id: string; name: string; at_ms: number; time_label: string; ais: string[] }
export interface RoutinesToday {
  /** Routines désactivées globalement : rien ne partira, aucune n'est listée. */
  scheduler_on: boolean;
  items: TodayRoutine[];
}

/** Prochaine exécution de chaque routine active si elle tombe dans le jour de Paris. */
export function routinesToday(list: { enabled: boolean; routines: Routine[] }, now: number): RoutinesToday {
  if (!list.enabled) return { scheduler_on: false, items: [] };
  const { start, end } = parisDay(now);
  const items = list.routines
    .filter((r) => r.enabled)
    .map((r) => ({ r, at: Date.parse(r.nextRunAt ?? "") }))
    .filter(({ at }) => at >= start && at < end)
    .sort((a, b) => a.at - b.at)
    .map(({ r, at }): TodayRoutine => ({
      id: r.id, name: clean(r.name, "Routine"), at_ms: at, time_label: parisTimeLabel(at),
      ais: r.action.kind === "council_prompt" ? families(r.action.agents) : [],
    }));
  return { scheduler_on: true, items };
}

// --- Dépenses sur 7 jours ----------------------------------------------------

export interface SpendPoint {
  /** Jour civil UTC (YYYY-MM-DD), celui du serveur. */
  date: string;
  day_label: string;
  usd: number;
  /** Dépense des agents (jobs, routines, boucle agentique) bornée par le plafond ; null si absente. */
  agent_usd: number | null;
  /** Coordonnées normalisées 0..1 pour une petite courbe. */
  x: number;
  y: number;
  tooltip: string;
}
export interface SpendWeek { points: SpendPoint[]; total_usd: number; total_label: string; note: string }

export function spendWeek(raw: unknown): SpendWeek | null {
  const usage = parseSevenDayUsage(raw);
  if (!usage) return null;
  const agents = parseAgentBudget(raw)?.agentCostsUsd ?? null;
  const max = Math.max(...usage.days.map((d) => d.estimatedUsd));
  const last = usage.days.length - 1; // toujours 7 jours (parseSevenDayUsage)
  const points = usage.days.map((d, i): SpendPoint => {
    const [y, m, day] = d.date.split("-").map(Number) as [number, number, number];
    const label = `${WEEKDAYS_SHORT[new Date(Date.UTC(y, m - 1, day)).getUTCDay()]} ${day === 1 ? "1er" : day} ${MONTHS_SHORT[m - 1]}`;
    const agent = agents?.[i] ?? null;
    return {
      date: d.date,
      day_label: label,
      usd: d.estimatedUsd,
      agent_usd: agent,
      x: i / last,
      y: max > 0 ? d.estimatedUsd / max : 0,
      tooltip: typo(`${label} : ${formatMoney(d.estimatedUsd)} estimés pour vos conversations${agent === null ? "" : `, ${formatMoney(agent)} pour les agents`}`),
    };
  });
  return {
    points,
    total_usd: usage.totalEstimatedUsd,
    total_label: typo(`${formatMoney(usage.totalEstimatedUsd)} sur 7 jours`),
    note: "Estimation d’après vos conversations, par jour UTC.",
  };
}

// --- Chargement --------------------------------------------------------------

/** Ce que l'accueil lit du client REST (`api` de api.ts ; injectable en test). */
export interface DashboardClient {
  agenticRuns(q: { status: string; limit: number }): Promise<unknown>;
  activeEngineRuns(limit: number): Promise<unknown>;
  workflows(limit: number): Promise<unknown>;
  routines: { list(): Promise<unknown>; runs(id: string): Promise<unknown> };
  listProjects(scope: "active"): Promise<unknown>;
  getProjectStatus(id: string): Promise<unknown>;
  usageQuotas(): Promise<unknown>;
  day(): Promise<unknown>;
  usageCosts(): Promise<unknown>;
}

export type TaskSourceId = "agentic" | "missions" | "workflows" | "routines";
export interface DashboardData {
  /** `missing` : sources illisibles, liste alors incomplète. null : aucune source lisible. */
  tasks: { items: DashTask[]; missing: TaskSourceId[] } | null;
  projects: { items: DashProject[]; total: number } | null;
  /** `quotas` : réponse brute, gardée pour appliquer `quota.update`. */
  credits: { quotas: UsageQuotasInput; rows: CreditRow[]; summary: CreditSummary } | null;
  /** Demandes qui vous attendent (`/api/day` → `to_validate.total`). */
  to_validate: number | null;
  night: Overnight | null;
  routines_today: RoutinesToday | null;
  spend: SpendWeek | null;
}

/** Plafonds des lectures : runs par statut, workflows récents, routines sondées. */
export const RUNS_LIMIT = 50;
export const WORKFLOWS_LIMIT = 50;
export const ROUTINES_PROBED = 12;

// Schémas des réponses lues, champ par champ : un élément mal formé (version décalée) rend sa
// source illisible plutôt que de casser l'accueil ou d'afficher un chiffre faux.
type Check = (v: Record<string, unknown>) => boolean;
const str = (v: unknown): v is string => typeof v === "string";
const strs = (o: Record<string, unknown>, keys: string[]): boolean => keys.every((k) => str(o[k]));
const isIds = (v: unknown): boolean => Array.isArray(v) && v.every(str);
const isAgentic: Check = (r) => strs(r, ["id", "goal", "model", "status", "created_at", "updated_at"]) && num(r.iterations) && num(r.tool_calls)
  && (r.conversation_id == null || str(r.conversation_id)) && isIds(r.agent_ids);
const isMission: Check = (m) => strs(m, ["id", "goal", "status", "conversation_id", "created_at", "updated_at"])
  && ["phase", "project_id", "project_name", "agentic_run_id"].every((k) => strOrNull(m[k])) && isIds(m.agent_ids);
const isDagStep = (d: unknown): boolean => isObj(d) && (d.index === undefined || num(d.index)) && (d.description === undefined || str(d.description));
const isWorkflow: Check = (w) => strs(w, ["id", "title", "goal", "status", "created_at"]) && num(w.current_step) && num(w.cost_usd)
  && Array.isArray(w.dag) && w.dag.every(isDagStep) && strOrNull(w.confirm_id) && strOrNull(w.started_at) && isIds(w.agent_ids);
const isRoutine: Check = (r) => strs(r, ["id", "name", "updatedAt"]) && typeof r.enabled === "boolean"
  && strOrNull(r.nextRunAt) && strOrNull(r.lastRunAt) && isObj(r.action)
  && (r.action.kind !== "council_prompt" || (Array.isArray(r.action.agents) && r.action.agents.every(str)));
const isRoutineRun: Check = (r) => strs(r, ["id", "status", "startedAt"]);
const isProject: Check = (p) => strs(p, ["id", "name"]);
const isLifecycle: Check = (l) => (l.last_workflow === null || (isObj(l.last_workflow) && isWorkflow(l.last_workflow)))
  && (l.latest_mission === null || (isObj(l.latest_mission) && str(l.latest_mission.status) && strOrNull(l.latest_mission.phase)));
/** Écrans qu'une cible de journée peut ouvrir (`DayNav` de my_day.ts) : une autre valeur casserait la navigation. */
const DAY_NAVS = new Set(["chats", "engine-runs", "agentic-runs", "proposals", "routines", "telegram"]);
const isDayItem: Check = (i) => strs(i, ["id", "title", "status", "at"]) && isObj(i.target) && DAY_NAVS.has(i.target.nav as string)
  && (i.target.conversation_id == null || str(i.target.conversation_id));
const isDay: Check = (d) => d.ok === true && isObj(d.to_validate) && num(d.to_validate.total)
  && isObj(d.today) && num(d.today.total) && Array.isArray(d.today.items) && d.today.items.every((i) => isObj(i) && isDayItem(i));

/** Liste `key` de la réponse, tous ses éléments valides ; null sinon (source illisible). */
function listOf<T>(resp: unknown, key: string, valid: Check): T[] | null {
  const list = isObj(resp) ? resp[key] : undefined;
  return Array.isArray(list) && list.every((v) => isObj(v) && valid(v)) ? (list as T[]) : null;
}

const settle = (p: Promise<unknown>): Promise<unknown> => p.catch(() => null);
/** Délai d'une lecture lente : certaines routes n'en ont pas côté client, une lecture bloquée ne doit pas figer l'accueil. */
export const SLOW_TIMEOUT_MS = 15_000;
const settleWithin = (p: Promise<unknown>, ms: number): Promise<unknown> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ms); });
  return Promise.race([settle(p), late]).finally(() => clearTimeout(timer));
};

/** Lectures rapides (les tâches), relues toutes les 8 s. */
export interface FastReads { running: unknown; confirm: unknown; missions: unknown; workflows: unknown }
/** Lectures lentes (routines, projets, crédits, journée, dépenses), relues moins souvent. */
export interface SlowReads {
  routines: unknown;
  routineRuns: Array<{ routine: Routine; runs: RoutineRun[] | null }>;
  projects: unknown;
  lifecycles: Map<string, LifecycleInput | null>;
  quotas: unknown;
  day: unknown;
  costs: unknown;
}

export async function readFast(client: DashboardClient): Promise<FastReads> {
  const [running, confirm, missions, workflows] = await Promise.all([
    settle(client.agenticRuns({ status: "running", limit: RUNS_LIMIT })),
    settle(client.agenticRuns({ status: "needs_confirm", limit: RUNS_LIMIT })),
    settle(client.activeEngineRuns(RUNS_LIMIT)),
    settle(client.workflows(WORKFLOWS_LIMIT)),
  ]);
  return { running, confirm, missions, workflows };
}

const routineListOf = (routines: unknown): Routine[] | null =>
  isObj(routines) && routines.ok === true ? listOf<Routine>(routines, "routines", isRoutine) : null;

/** Deux vagues : listes, puis exécutions des routines et état des projets affichés. */
export async function readSlow(client: DashboardClient, timeoutMs = SLOW_TIMEOUT_MS): Promise<SlowReads> {
  const settle = (p: Promise<unknown>): Promise<unknown> => settleWithin(p, timeoutMs);
  const [routines, projects, quotas, day, costs] = await Promise.all([
    settle(client.routines.list()),
    settle(client.listProjects("active")),
    settle(client.usageQuotas()),
    settle(client.day()),
    settle(client.usageCosts()),
  ]);
  // Une exécution manuelle ne touche pas `lastRunAt` : on sonde les routines les plus récemment actives.
  const probed = [...(routineListOf(routines) ?? [])]
    .sort((a, b) => (b.lastRunAt ?? b.updatedAt).localeCompare(a.lastRunAt ?? a.updatedAt))
    .slice(0, ROUTINES_PROBED);
  const shown = (listOf<ProjectInput>(projects, "projects", isProject) ?? []).slice(0, PROJECTS_LIMIT);
  const [routineRuns, statuses] = await Promise.all([
    Promise.all(probed.map(async (routine) => ({ routine, runs: listOf<RoutineRun>(await settle(client.routines.runs(routine.id)), "runs", isRoutineRun) }))),
    Promise.all(shown.map(async (p) => {
      const s = await settle(client.getProjectStatus(p.id));
      return [p.id, isObj(s) && s.ok === true && isLifecycle(s) ? (s as unknown as LifecycleInput) : null] as const;
    })),
  ]);
  return { routines, routineRuns, projects, lifecycles: new Map(statuses), quotas, day, costs };
}

/** Lectures lentes pas encore arrivées (première visite) : aucune routine en cours n'est inventée ni déclarée illisible. */
export const PENDING_SLOW: SlowReads = {
  routines: { ok: true, enabled: false, routines: [] }, routineRuns: [], projects: null, lifecycles: new Map(), quotas: null, day: null, costs: null,
};

/** Événement `quota.update` gardé dans les lectures lentes, pour que la relecture rapide suivante ne le défasse pas. */
export function slowWithQuotaUpdate(slow: SlowReads, provider: ProviderQuotaInput): SlowReads {
  const q = parseUsageQuotas(slow.quotas);
  return q ? { ...slow, quotas: applyQuotaUpdate(q, provider) } : slow;
}

/** Assemble l'accueil. Une source en échec rend sa section `null` (ou la marque incomplète), jamais une valeur inventée. */
export function assemble(fast: FastReads, slow: SlowReads, now: number): DashboardData {
  const routineList = routineListOf(slow.routines);
  // Les restes d'essais ne sont pas des projets de l'utilisateur : ni comptés ni listés à l'Accueil.
  const projectList = listOf<ProjectInput>(slow.projects, "projects", isProject)?.filter((p) => !isTestProjectName(p.name)) ?? null;
  const workflowProjects = new Map<string, { id: string; name: string }>();
  for (const p of (projectList ?? []).slice(0, PROJECTS_LIMIT)) {
    const wf = slow.lifecycles.get(p.id)?.last_workflow;
    if (wf) workflowProjects.set(wf.id, { id: p.id, name: p.name });
  }

  const agentic = [listOf<AgenticRunInput>(fast.running, "runs", isAgentic), listOf<AgenticRunInput>(fast.confirm, "runs", isAgentic)];
  const missionList = listOf<MissionInput>(fast.missions, "runs", isMission);
  const workflowList = listOf<WorkflowInput>(fast.workflows, "workflows", isWorkflow);
  // Une liste lue jusqu'à son plafond peut être tronquée (les workflows sont lus tous statuts confondus).
  const partial = (list: unknown[] | null, limit: number): boolean => list === null || list.length >= limit;
  const missing: TaskSourceId[] = [];
  if (agentic.some((a) => partial(a, RUNS_LIMIT))) missing.push("agentic");
  if (partial(missionList, RUNS_LIMIT)) missing.push("missions");
  if (partial(workflowList, WORKFLOWS_LIMIT)) missing.push("workflows");
  // Au-delà des routines sondées, une exécution en cours peut échapper à la lecture.
  if (!routineList || routineList.length > ROUTINES_PROBED || slow.routineRuns.some((r) => r.runs === null)) missing.push("routines");
  const readable = [...agentic, missionList, workflowList, routineList].some((s) => s !== null);
  const tasks = readable
    ? {
        items: buildTasks({
          // Un run passé en attente entre les deux lectures n'apparaît qu'une fois, dans son dernier état.
          agentic: [...new Map(agentic.flatMap((a) => a ?? []).map((r) => [r.id, r])).values()],
          missions: missionList,
          workflows: workflowList,
          routines: slow.routineRuns.flatMap(({ routine, runs }) => (runs ? [{ routine, runs }] : [])),
          workflowProjects,
        }, now),
        missing,
      }
    : null;

  const q = parseUsageQuotas(slow.quotas);
  const day = isObj(slow.day) && isDay(slow.day) ? (slow.day as unknown as Day) : null;
  return {
    tasks,
    // Compteurs des projets seulement sur une liste complète ; une routine n'a pas de projet.
    projects: projectList
      ? buildProjects(projectList, slow.lifecycles, tasks && tasks.missing.every((m) => m === "routines") ? tasks.items : null)
      : null,
    credits: q ? { quotas: q, rows: creditRows(q, now), summary: creditSummary(q, now) } : null,
    to_validate: day ? day.to_validate.total : null,
    night: day ? finishedOvernight(day, now) : null,
    routines_today: routineList ? routinesToday({ enabled: (slow.routines as { enabled?: unknown }).enabled === true, routines: routineList }, now) : null,
    spend: spendWeek(slow.costs),
  };
}

/** Tout l'accueil en une fois : lectures rapides et lentes en parallèle. */
export async function loadDashboard(client: DashboardClient, now = Date.now()): Promise<DashboardData> {
  const [fast, slow] = await Promise.all([readFast(client), readSlow(client)]);
  return assemble(fast, slow, now);
}

/** Événement WebSocket `engine.phase` : la phase de la mission, en direct ; une erreur la marque. */
export function withEnginePhase(data: DashboardData, ev: { runId: string; phase: string; status: string }): DashboardData {
  if (!data.tasks) return data;
  const id = `mission:${ev.runId}`;
  const i = phaseIndex(ev.phase);
  const items = data.tasks.items.map((t): DashTask => {
    if (t.id !== id) return t;
    if (ev.status === "error") return { ...t, state: "error" };
    return t.state === "running" && i >= 0 ? { ...t, step: missionStep(i) } : t;
  });
  return { ...data, tasks: { ...data.tasks, items } };
}

/** Événement WebSocket `quota.update` : jauges recalculées pour l'IA concernée. */
export function withQuotaUpdate(data: DashboardData, provider: ProviderQuotaInput, now: number): DashboardData {
  if (!data.credits) return data;
  const quotas = applyQuotaUpdate(data.credits.quotas, provider);
  return { ...data, credits: { quotas, rows: creditRows(quotas, now), summary: creditSummary(quotas, now) } };
}
