// Accueil : panneau de détail d'une tâche (étapes et journal récent), d'après
// les routes de lecture existantes : `/api/workflows/:id`,
// `/api/agentic/runs/:id`, `/api/engine/runs/:id`. Rien d'inventé : une
// réponse illisible donne `null`, une information absente n'est pas affichée.
import { PHASES, PHASE_LABEL, clean, parisTimeLabel, phaseIndex, stepIndex, type DashTask } from "./dashboard.ts";

export type StepState = "done" | "current" | "todo" | "failed";
export interface DetailStep { label: string; state: StepState }
export interface JournalLine { id: string; time_label: string; text: string; failed: boolean }
export interface TaskDetail { steps: DetailStep[]; journal: JournalLine[] }

/** Lignes de journal montrées, les plus récentes d'abord. */
export const JOURNAL_MAX = 8;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const okBody = (raw: unknown): Record<string, unknown> | null => (isObj(raw) && raw.ok === true ? raw : null);
const timeOf = (iso: unknown): number => Date.parse(typeof iso === "string" ? iso : "");
const timeLabel = (ms: number): string => (Number.isFinite(ms) ? parisTimeLabel(ms) : "");
const str = (v: unknown): boolean => typeof v === "string";
const strOrNull = (v: unknown): boolean => v === null || typeof v === "string";
/** Chaque ligne validée avant usage : une réponse mal formée donne null, jamais une exception. */
const all = (list: unknown[], ok: (o: Record<string, unknown>) => boolean): boolean => list.every((v) => isObj(v) && ok(v));
const isStepRow = (r: Record<string, unknown>): boolean => typeof r.step_index === "number" && str(r.tool_id) && str(r.status)
  && strOrNull(r.error) && strOrNull(r.started_at) && strOrNull(r.finished_at);
const isDagEntry = (d: Record<string, unknown>): boolean => (d.index === undefined || typeof d.index === "number")
  && (d.description === undefined || str(d.description)) && (d.tool_id === undefined || str(d.tool_id));
const isEvent = (e: Record<string, unknown>): boolean => typeof e.seq === "number" && str(e.fn_name) && strOrNull(e.tool_id)
  && typeof e.ok === "boolean" && typeof e.blocked_by_safety === "boolean" && strOrNull(e.error) && strOrNull(e.result_preview) && str(e.created_at);

interface StepRow { step_index: number; tool_id: string; status: string; error: string | null; started_at: string | null; finished_at: string | null }
const STEP_STATE: Record<string, StepState> = { done: "done", skipped: "done", failed: "failed", running: "current" };
const STEP_VERB: Record<string, string> = { done: "terminée", skipped: "sautée", failed: "échouée", running: "en cours" };

export function workflowDetail(raw: unknown): TaskDetail | null {
  const body = okBody(raw);
  const wf = body && isObj(body.workflow) ? body.workflow : null;
  if (!wf || !str(wf.status) || typeof wf.current_step !== "number" || !Array.isArray(wf.dag) || !Array.isArray(body!.steps)
    || !all(wf.dag, isDagEntry) || !all(body!.steps, isStepRow)) return null;
  const rows = new Map((body!.steps as StepRow[]).map((r) => [r.step_index, r]));
  const live = wf.status === "running" || wf.status === "paused";
  const dag = wf.dag as Array<{ index?: number; description?: string; tool_id?: string }>;
  const labels = new Map(dag.map((d, i) => [stepIndex(d, i), clean(d.description || d.tool_id, `Étape ${i + 1}`)]));
  const steps = [...labels].map(([index, label]): DetailStep => {
    const row = rows.get(index);
    const state = row ? STEP_STATE[row.status] : undefined;
    return { label, state: state ?? (live && index === wf.current_step ? "current" : "todo") };
  });
  const journal = [...rows.values()]
    .filter((r) => STEP_VERB[r.status])
    .map((r) => ({ r, at: timeOf(r.finished_at ?? r.started_at) }))
    .map((x) => ({ ...x, key: Number.isFinite(x.at) ? x.at : 0 }))
    .sort((a, b) => b.key - a.key || b.r.step_index - a.r.step_index)
    .slice(0, JOURNAL_MAX)
    .map(({ r, at }): JournalLine => ({
      id: `step-${r.step_index}`,
      time_label: timeLabel(at),
      text: clean(`${labels.get(r.step_index) ?? r.tool_id} : ${STEP_VERB[r.status]}${r.error ? `, ${r.error}` : ""}`, ""),
      failed: r.status === "failed",
    }));
  return { steps, journal };
}

interface AgenticEvent { seq: number; fn_name: string; tool_id: string | null; ok: boolean; blocked_by_safety: boolean; error: string | null; result_preview: string | null; created_at: string }

export function agenticDetail(raw: unknown): TaskDetail | null {
  const body = okBody(raw);
  if (!body || !Array.isArray(body.events) || !all(body.events, isEvent)) return null;
  const journal = (body.events as AgenticEvent[]).slice(-JOURNAL_MAX).reverse().map((e): JournalLine => {
    let outcome = "";
    if (e.blocked_by_safety) outcome = " : bloqué par la sécurité";
    else if (!e.ok) outcome = ` : échec${e.error ? `, ${e.error}` : ""}`;
    else if (e.result_preview) outcome = ` : ${e.result_preview}`;
    return {
      id: `event-${e.seq}`,
      time_label: timeLabel(timeOf(e.created_at)),
      text: clean(`${e.tool_id ?? e.fn_name}${outcome}`, ""),
      failed: e.blocked_by_safety || !e.ok,
    };
  });
  return { steps: [], journal };
}

export function missionDetail(raw: unknown): TaskDetail | null {
  const body = okBody(raw);
  const run = body && isObj(body.run) ? body.run : null;
  const optStr = (v: unknown): boolean => v === undefined || strOrNull(v);
  if (!run || !str(run.status) || !strOrNull(run.phase) || !optStr(run.updated_at) || !optStr(run.error) || !optStr(run.guard_reason)) return null;
  const at = timeLabel(timeOf(run.updated_at));
  const current = phaseIndex(typeof run.phase === "string" ? run.phase : null);
  const steps = PHASES.map((p, i): DetailStep => {
    let state: StepState = i < current ? "done" : i === current ? "current" : "todo";
    if (run.status === "done") state = "done";
    else if (i === current && run.status === "error") state = "failed";
    return { label: PHASE_LABEL[p].charAt(0).toUpperCase() + PHASE_LABEL[p].slice(1), state };
  });
  const journal: JournalLine[] = [];
  if (typeof run.error === "string" && run.error) journal.push({ id: "error", time_label: at, text: clean(run.error, ""), failed: true });
  if (typeof run.guard_reason === "string" && run.guard_reason) {
    journal.push({ id: "guard", time_label: at, text: clean(`Garde-fou : ${run.guard_reason}`, ""), failed: false });
  }
  return { steps, journal };
}

/** Lecture du détail selon le type de tâche ; une routine n'a pas de route de détail. */
export interface DetailClient {
  workflow(id: string): Promise<unknown>;
  agenticRun(id: string): Promise<unknown>;
  engineRun(id: string): Promise<unknown>;
}

export async function loadTaskDetail(client: DetailClient, task: DashTask): Promise<TaskDetail | null> {
  const read = (p: Promise<unknown>): Promise<unknown> => p.catch(() => null);
  const id = task.id.slice(task.id.indexOf(":") + 1);
  if (task.kind === "workflow") return workflowDetail(await read(client.workflow(id)));
  if (task.kind === "agentic") return agenticDetail(await read(client.agenticRun(id)));
  if (task.kind === "mission") return missionDetail(await read(client.engineRun(id)));
  return null;
}

/**
 * « Arrêter » n'existe que là où l'arrêt agit vraiment : un workflow lancé mais en pause. L'exécuteur
 * ne relit pas l'annulation entre deux vagues, un workflow en cours continuerait.
 */
export const canStop = (task: DashTask): boolean => task.kind === "workflow" && task.open.nav === "workflows" && task.state !== "running";
