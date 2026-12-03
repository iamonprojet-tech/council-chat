// Interface v2, écran « À valider » : logique pure. La liste vient de
// GET /api/day (`to_validate`, type lu dans le préfixe de l'identifiant), le
// détail des routes existantes de chaque type. Une ligne du tableau des faits
// n'existe que si l'information existe : rien n'est deviné.

import { formatAge, type DayItem, type DayState, type DayTarget } from "./my_day.ts";
import type { HumanQuestion } from "./ask_human.ts";

export type InboxKind = "question" | "agentic_run" | "engine_plan" | "approval" | "workflow" | "broker" | "mission";
export type InboxTab = "all" | "actions" | "questions";

export interface InboxItem {
  /** Identifiant de `/api/day` (`question:<id>`…) ou `broker:<id>`. */
  key: string;
  kind: InboxKind;
  ref: string;
  title: string;
  summary: string;
  at: string;
  /** Écran qui traite l'élément ; `null` : aucun écran dans le cockpit. */
  target: DayTarget | null;
  /** Jeton d'état (confirmation d'une étape en pause) : s'il change, le détail est relu. */
  version?: string;
  /** S.7, de `/api/day` : prête à approuver ou à renouveler. */
  state?: DayState;
}

export interface Fact {
  label: string;
  value: string;
  detail?: string;
  tone?: "rev" | "irrev";
  /** Texte long (aperçu) : affiché en bloc, retours à la ligne gardés. */
  block?: boolean;
}

const KINDS: ReadonlySet<string> = new Set(["question", "agentic_run", "engine_plan", "approval", "workflow", "broker", "mission"]);

const SUMMARY: Record<Exclude<InboxKind, "question">, string> = {
  agentic_run: "Run agentique, attend votre accord",
  engine_plan: "Mission, plan à valider",
  approval: "Approbation, se décide sur Telegram",
  workflow: "Proposition, à approuver",
  broker: "Action externe",
  mission: "Projet prêt, à valider",
};

/** S.7 : seuls un run agentique et un plan de mission peuvent être à renouveler. */
const RENEW_SUMMARY: Partial<Record<InboxKind, string>> = {
  agentic_run: "Run agentique, confirmation expirée, à renouveler",
  engine_plan: "Mission, plan à renouveler",
};

function questionSummary(q: HumanQuestion | undefined): string {
  if (!q) return "Question";
  const n = q.options.length;
  if (n === 0) return "Question, réponse libre";
  return `Question, ${n} réponse${n > 1 ? "s" : ""} proposée${n > 1 ? "s" : ""}`;
}

/** Demandes de `/api/day` ; un type inconnu est ignoré plutôt que mal décrit. */
export function itemsFromDay(items: DayItem[], questions: HumanQuestion[]): InboxItem[] {
  const out: InboxItem[] = [];
  for (const it of items) {
    const cut = it.id.indexOf(":");
    const kind = it.id.slice(0, cut);
    if (cut < 1 || !KINDS.has(kind)) continue;
    const ref = it.id.slice(cut + 1);
    const k = kind as InboxKind;
    out.push({
      key: it.id, kind: k, ref, title: it.title, at: it.at,
      summary: it.state === "to_renew" && RENEW_SUMMARY[k] ? RENEW_SUMMARY[k]
        : k === "question" ? questionSummary(questions.find((q) => q.id === ref))
        : k === "workflow" && it.status === "paused" ? PAUSED_SUMMARY : SUMMARY[k],
      // Un projet prêt s'ouvre sur sa page (si l'interface v3 est là) ; les autres vont à l'écran qui les traite.
      target: k === "mission" ? { ...it.target, mission_id: ref } : it.target.nav === "telegram" || it.target.nav === "inbox" ? null : it.target,
      ...(it.state ? { state: it.state } : {}),
    });
  }
  return out;
}

/**
 * Les demandes sont celles de `/api/day` (même total que le badge) ; une source détaillée
 * (workflow en pause, courtier) ne fait que compléter l'élément de même identifiant, sa
 * date restant celle du serveur (ordre de la liste).
 */
export function withDetails(fromDay: InboxItem[], detailed: InboxItem[]): InboxItem[] {
  return fromDay.map((i) => {
    const d = detailed.find((x) => x.key === i.key);
    return d ? { ...d, at: i.at, ...(i.state ? { state: i.state } : {}) } : i;
  });
}

/** Plus récentes d'abord, comme `/api/day`. */
export function mergeItems(a: InboxItem[], b: InboxItem[]): InboxItem[] {
  return [...a, ...b].sort((x, y) => y.at.localeCompare(x.at));
}

/** « Tout » = le total du serveur (`/api/day`, celui du badge), demandes plus anciennes non listées comprises. */
export function tabCounts(items: InboxItem[], total = items.length): Record<InboxTab, number> {
  const questions = items.filter((i) => i.kind === "question").length;
  return { all: total, actions: items.length - questions, questions };
}

export function inTab(items: InboxItem[], tab: InboxTab): InboxItem[] {
  if (tab === "all") return items;
  return items.filter((i) => (i.kind === "question") === (tab === "questions"));
}

/** Âge court de la liste : « 12 min », « 1 h ». */
export function shortAge(at: string, now: Date): string {
  return formatAge(at, now).replace(/^il y a /, "");
}

/** Élément à montrer après une décision : celui qui prend la place, sinon le précédent. */
export function nextKey(items: InboxItem[], removed: string): string | null {
  const i = items.findIndex((it) => it.key === removed);
  const rest = items.filter((it) => it.key !== removed);
  if (rest.length === 0) return null;
  return rest[Math.min(Math.max(i, 0), rest.length - 1)].key;
}

/** « Oui, supprimable ; les notifications restent » → valeur, précision et ton. */
export function reversibleFact(text: string): Fact {
  const m = /\s*[;:]\s+/.exec(text);
  const value = m ? text.slice(0, m.index) : text;
  const rest = m ? text.slice(m.index + m[0].length) : "";
  const tone = /^oui/i.test(value) ? "rev" : /^non/i.test(value) ? "irrev" : undefined;
  const fact: Fact = { label: "Réversible", value };
  if (rest) fact.detail = rest.charAt(0).toUpperCase() + rest.slice(1);
  if (tone) fact.tone = tone;
  return fact;
}

const usd = (n: number): string => `${n.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} $`;

// ── Détails lus sur les routes existantes, validés avant usage ──────────────

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

export interface AgenticRun {
  id: string;
  goal: string;
  model: string | null;
  pending_tool_id: string | null;
  confirm_id: string | null;
  created_at: string;
}

export interface PendingTool {
  id: string;
  tool_id: string;
  args_json: string;
  risk_level: string;
  reason: string;
  estimated_cost: string | null;
  expires_at: string;
  /** Empreinte serveur de l'action affichée (outil, arguments, serveur) ; `null` si absente. */
  action_sha256: string | null;
  status?: string;
}

export interface EngineRun {
  id: string;
  goal: string;
  status: string;
  project_id: string | null;
  project_name: string | null;
  access_mode: string;
  confirm_id: string | null;
  plan_preview: string | null;
  planned_by_council: boolean | null;
  legacy_plan_upgrade_available: boolean;
  /** Confirmation expirée que le serveur sait réémettre (même plan, sans appel IA). */
  plan_confirm_reissue_available: boolean;
  created_at: string;
}

export interface WorkflowStep {
  tool_id: string;
  description: string | null;
  /** Arguments exacts du DAG, ce que l'accord autorise ; la description vient d'une IA. */
  args: string;
}

/** Étape en attente d'accord d'un workflow en pause (point de contrôle). */
export interface WorkflowCheckpoint {
  confirm_id: string;
  /** Rang de l'étape dans le DAG (1, 2…) ; `null` si elle n'y figure pas. */
  position: number | null;
  tool_id: string;
  description: string | null;
  /** Arguments du DAG ; remplacés par ceux de la confirmation signée une fois vérifiée. */
  args: string;
  /** Vrai seulement si la confirmation signée a été relue (outil identique) : ses arguments sont ceux affichés. */
  verified: boolean;
  action_sha256?: string;
}

export interface Workflow {
  id: string;
  title: string;
  goal: string;
  status: string;
  checkpoint: WorkflowCheckpoint | null;
  cost_usd: number;
  created_at: string;
  expires_at: string | null;
  payload_sha256: string | null;
  steps: WorkflowStep[];
}

export function parseAgenticRun(j: unknown): AgenticRun | null {
  const r = isObj(j) && j.ok === true ? j.run : null;
  if (!isObj(r) || !str(r.id) || typeof r.goal !== "string" || !str(r.created_at)) return null;
  return {
    id: r.id as string, goal: r.goal, model: str(r.model), pending_tool_id: str(r.pending_tool_id),
    confirm_id: str(r.confirm_id), created_at: r.created_at as string,
  };
}

/** Confirmation en attente du run (`/api/tools/pending`), par son identifiant. */
export function findPendingTool(j: unknown, confirmId: string | null): PendingTool | null {
  const list = isObj(j) && Array.isArray(j.pending) ? j.pending : [];
  const p = list.find((x: unknown) => isObj(x) && x.id === confirmId);
  if (!isObj(p) || !str(p.tool_id) || typeof p.args_json !== "string") return null;
  return {
    id: p.id as string, tool_id: p.tool_id as string, args_json: p.args_json, risk_level: str(p.risk_level) ?? "",
    reason: str(p.reason) ?? "", estimated_cost: str(p.estimated_cost), expires_at: str(p.expires_at) ?? "",
    action_sha256: str(p.action_sha256), ...(typeof p.status === "string" ? { status: p.status } : {}),
  };
}

export function parseEngineRun(j: unknown): EngineRun | null {
  const r = isObj(j) ? j.run : null;
  if (!isObj(r) || !str(r.id) || typeof r.goal !== "string" || !str(r.created_at)) return null;
  return {
    id: r.id as string, goal: r.goal, status: str(r.status) ?? "", project_id: str(r.project_id), project_name: str(r.project_name),
    access_mode: str(r.access_mode) ?? "", confirm_id: str(r.confirm_id), plan_preview: str(r.plan_preview) || null,
    planned_by_council: typeof r.planned_by_council === "boolean" ? r.planned_by_council : null,
    legacy_plan_upgrade_available: r.legacy_plan_upgrade_available === true, created_at: r.created_at as string,
    plan_confirm_reissue_available: r.plan_confirm_reissue_available === true,
  };
}

export function parseWorkflow(j: unknown): Workflow | null {
  const w = isObj(j) && j.ok === true ? j.workflow : null;
  if (!isObj(w) || !str(w.id) || typeof w.title !== "string" || !str(w.created_at)) return null;
  const dag = Array.isArray(w.dag) ? w.dag : [];
  const steps = (dag.filter(isObj)).map((s) => ({ tool_id: str(s.tool_id) ?? "", description: str(s.description) || null, args: JSON.stringify(s.args ?? {}) }));
  // En pause sur un point de contrôle : l'étape courante, lue dans les étapes exécutées ; sans elle, rien à montrer donc rien à approuver.
  let checkpoint: WorkflowCheckpoint | null = null;
  const rows = isObj(j) && Array.isArray(j.steps) ? j.steps.filter(isObj) : [];
  // `current_step` est l'index du DAG (`dag[].index`, à partir de 1 pour un workflow issu du chat), jamais un rang de tableau.
  const row = rows.find((r) => r.step_index === w.current_step);
  if (w.status === "paused" && str(w.confirm_id) && row && str(row.tool_id)) {
    const at = dag.findIndex((s) => isObj(s) && s.index === w.current_step);
    const spec = at >= 0 ? (dag[at] as Record<string, unknown>) : null;
    checkpoint = { confirm_id: w.confirm_id as string, position: at >= 0 ? at + 1 : null, tool_id: row.tool_id as string,
      description: spec ? str(spec.description) || null : null, args: JSON.stringify(row.args ?? {}), verified: false };
  }
  return {
    id: w.id as string, title: w.title, goal: str(w.goal) ?? "", status: str(w.status) ?? "", checkpoint, created_at: w.created_at as string,
    cost_usd: typeof w.cost_usd === "number" && Number.isFinite(w.cost_usd) ? w.cost_usd : 0,
    expires_at: str(w.expires_at), payload_sha256: str(w.payload_sha256),
    steps,
  };
}

// ── Tableau des faits par type ──────────────────────────────────────────────

export function workflowFacts(wf: Workflow): Fact[] {
  const n = wf.steps.length;
  const facts: Fact[] = [];
  const c = wf.checkpoint;
  if (c) {
    const what = c.description ?? c.tool_id;
    facts.push({ label: "Ce qui va se passer", value: c.position ? `Exécuter l’étape ${c.position} : ${what}` : `Exécuter : ${what}`, detail: "Puis le workflow reprend" });
  }
  else if (wf.goal) facts.push({ label: "Ce qui va se passer", value: wf.goal, detail: `${n} étape${n > 1 ? "s" : ""}` });
  facts.push({ label: "Coût", value: `${usd(wf.cost_usd)} dépensés jusqu’ici`, detail: "Aucune estimation de la suite n’est fournie" });
  return facts;
}

/**
 * L'exécuteur résout `input_step`/`text_from_step` avant de signer la confirmation : seuls
 * les arguments de cette confirmation (`GET /api/tools/pending`) disent ce qui sera exécuté.
 * Outil différent ou confirmation absente : étape non vérifiée, donc non approuvable.
 */
export function verifyCheckpoint(c: WorkflowCheckpoint, pending: PendingTool | null): WorkflowCheckpoint {
  const review = bannerCheckpoint(c.tool_id, c.confirm_id, pending, "approved");
  if (review.args === null || !pending?.action_sha256) return { ...c, verified: false, action_sha256: undefined };
  return { ...c, args: review.args, verified: true, action_sha256: pending.action_sha256 };
}

/** L'accord exige la confirmation affichée, ses arguments lisibles et l'empreinte de cette action. */
export function bannerCheckpoint(
  toolId: string, confirmId: string, pending: PendingTool | null, decision: "approved" | "denied",
): { args: string | null; body: Record<string, unknown> | null } {
  if (pending && pending.id === confirmId && pending.tool_id === toolId && /^[a-f0-9]{64}$/.test(pending.action_sha256 ?? "")) {
    try {
      if (isObj(JSON.parse(pending.args_json))) return {
        args: pending.args_json,
        body: { decision, confirm_id: confirmId, strict: true, action_sha256: pending.action_sha256 },
      };
    } catch { /* ne jamais proposer un accord sur des arguments illisibles */ }
  }
  return { args: null, body: decision === "denied" ? { decision, confirm_id: confirmId } : null };
}

/**
 * Décision d'un workflow : la proposition par son empreinte, un point de contrôle par sa
 * confirmation affichée. Pour une proposition, `confirm_id: ""` : ignoré tant qu'elle est en
 * attente, il fait refuser (409) par le serveur la décision si, entre-temps, le workflow s'est
 * arrêté sur une étape jamais affichée ici.
 */
export function workflowDecisionBody(wf: Workflow, decision: "approved" | "denied"): Record<string, unknown> | null {
  const c = wf.checkpoint;
  if (c?.verified && c.action_sha256) return { decision, confirm_id: c.confirm_id, strict: true, action_sha256: c.action_sha256 };
  if (c) return decision === "denied" ? { decision, confirm_id: c.confirm_id } : null;
  if (wf.status !== "pending_approval" || (decision === "approved" && !wf.payload_sha256)) return null;
  return { decision, payload_sha256: wf.payload_sha256, confirm_id: "" };
}

/** Run agentique décidable ici : sa confirmation est affichée, en attente, avec son empreinte. */
export function agenticDecidable(pending: PendingTool | null): pending is PendingTool & { action_sha256: string } {
  return pending !== null && pending.action_sha256 !== null;
}

/** Corps de la décision d'un run agentique : la confirmation et l'action affichées, jamais d'autres. */
export function agenticDecisionBody(pending: PendingTool & { action_sha256: string }, decision: "approved" | "denied"): Record<string, string> {
  return { decision, confirm_id: pending.id, action_sha256: pending.action_sha256 };
}

const AGENTIC_STALE_CODES: ReadonlySet<unknown> = new Set(["CONFIRM_STALE", "CONFIRM_CLOSED", "ACTION_CHANGED", "RUN_NOT_PAUSED"]);

/** Refus parce que l'action affichée n'est plus celle en attente (409, ou 400 d'un run déjà repris) : à relire. Les autres refus gardent leur message. */
export function agenticStale(body: unknown): boolean {
  return isObj(body) && AGENTIC_STALE_CODES.has(body.code);
}

/** Corps de la décision d'un plan : la confirmation affichée, jamais une autre. */
export function planDecisionBody(run: EngineRun, decision: "approved" | "denied"): { decision: string; confirm_id: string | null } {
  return { decision, confirm_id: run.confirm_id };
}

/** Mission encore à décider ; traitée ailleurs entre la liste et le détail, elle ne l'est plus. */
export function planPending(run: EngineRun): boolean {
  return run.status === "awaiting_plan_approval";
}

/** Un plan illisible bloque l'approbation, sauf plan historique à sécuriser. */
export function planApprovable(run: EngineRun): boolean {
  return run.plan_preview !== null || run.legacy_plan_upgrade_available;
}

/** Échéance d'une demande : « Valable jusqu’au 14 octobre à 18:05 » ; rien si la date est illisible. */
export function validUntil(iso: string | null): string {
  const t = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(t)) return "";
  const d = new Date(t);
  return `Valable jusqu’au ${d.toLocaleDateString("fr-FR", { day: "numeric", month: "long" })} à ${d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}`;
}

const RISK: Record<string, string> = { low: "faible", medium: "moyen", high: "élevé" };

export function riskLabel(level: string): string {
  return RISK[level] ?? level;
}

/** Arguments d'outil lisibles ; un texte qui n'est pas du JSON est montré tel quel. */
export function prettyArgs(json: string): string {
  try {
    return JSON.stringify(JSON.parse(json), null, 2);
  } catch {
    return json;
  }
}

const NAVS: ReadonlySet<unknown> = new Set<DayTarget["nav"]>(["chats", "engine-runs", "agentic-runs", "proposals", "routines", "telegram", "inbox"]);

const STATES: ReadonlySet<unknown> = new Set<DayState>(["ready", "to_renew"]);
const count = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Bloc `to_validate` de `/api/day`, validé ; `null` si la réponse est inexploitable. Un élément mal formé est écarté. */
export function parseToValidate(j: unknown): { items: DayItem[]; total: number; ready: number; to_renew: number } | null {
  const tv = isObj(j) && j.ok === true ? j.to_validate : null;
  if (!isObj(tv) || !Array.isArray(tv.items) || !count(tv.total) || !count(tv.ready) || !count(tv.to_renew)) return null;
  const items: DayItem[] = [];
  for (const i of tv.items) {
    const t = isObj(i) ? i.target : null;
    if (!isObj(i) || !str(i.id) || typeof i.title !== "string" || !str(i.at) || !isObj(t) || !NAVS.has(t.nav)) continue;
    const target: DayTarget = { nav: t.nav as DayTarget["nav"] };
    if (str(t.conversation_id)) target.conversation_id = t.conversation_id as string;
    const item: DayItem = { id: i.id as string, title: i.title, status: str(i.status) ?? "", at: i.at as string, target };
    if (STATES.has(i.state)) item.state = i.state as DayState;
    items.push(item);
  }
  return { items, total: tv.total, ready: tv.ready, to_renew: tv.to_renew };
}

/** Questions en attente de `/api/questions`, validées ; une réponse illisible vaut liste vide. */
export function parseQuestions(j: unknown): HumanQuestion[] {
  const list = isObj(j) && j.ok === true && Array.isArray(j.questions) ? j.questions : [];
  return list.filter(isObj).filter((q) => str(q.id) && typeof q.question === "string" && Array.isArray(q.options)).map((q) => ({
    id: q.id as string, conversation_id: str(q.conversation_id) ?? "", question: q.question as string,
    options: (q.options as unknown[]).filter((o): o is string => typeof o === "string"), status: "pending" as const,
    answer: null, answered_by: null, created_at: str(q.created_at) ?? "", answered_at: null,
  }));
}

/**
 * Confirmations encore décidables (`GET /api/tools/pending`) : statut « pending » tel que
 * le serveur le donne, lui qui applique l'expiration (15 min) ; l'horloge locale n'en juge pas.
 */
export function liveConfirmIds(j: unknown): Set<string> {
  const list = isObj(j) && j.ok === true && Array.isArray(j.pending) ? j.pending : [];
  return new Set(list.filter(isObj).filter((p) => str(p.id) && p.status === "pending").map((p) => p.id as string));
}

const PAUSED_SUMMARY = "Workflow, étape à confirmer";

/**
 * Workflows en pause sur une étape à confirmer (`GET /api/workflows`) : /api/day les
 * liste, cette source y ajoute le jeton de la confirmation. Aucun écran du cockpit ne
 * les traite ailleurs : pas de cible.
 */
export function pausedWorkflowItems(j: unknown, live: ReadonlySet<string>): InboxItem[] {
  const list = isObj(j) && j.ok === true && Array.isArray(j.workflows) ? j.workflows : [];
  return list.filter(isObj)
    .filter((w) => str(w.id) && w.status === "paused" && live.has(w.confirm_id as string) && typeof w.title === "string" && str(w.created_at))
    .map((w) => ({
      key: `workflow:${w.id as string}`, kind: "workflow" as const, ref: w.id as string, title: (w.title as string) || "Workflow",
      summary: PAUSED_SUMMARY, at: w.created_at as string, target: null, version: w.confirm_id as string,
    }));
}

/** Réponse de liste exploitable : `{ ok: true, <champ>: [...] }`. Une liste vide valide n'est pas une panne. */
export function listReply(j: unknown, field: string): boolean {
  return isObj(j) && j.ok === true && Array.isArray(j[field]);
}
