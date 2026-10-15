// Spec 019 PR 3 — « Ma journée » : GET /api/day, sous l'auth session globale.
//
// Lecture seule : agrège des sources EXISTANTES, sans rien écrire ni appeler
// d'IA ou de sous-processus.
//   À valider   : ce qui attend une décision humaine, et seulement cela :
//                 questions à l'humain ; approbations Telegram (hors `smoke`,
//                 un test) ; runs agentiques `needs_confirm` et workflows en
//                 pause dont la confirmation est encore décidable (une
//                 confirmation expirée n'est plus une demande : pause
//                 technique) ; propositions `pending_approval` non expirées ;
//                 plans de mission encore à décider (une demande expirée se
//                 réémet à l'identique, la décision reste due) ; effets du
//                 courtier proposés ou à trancher, gate `broker.enabled`.
//                 Une ligne = une demande, identifiant préfixé par son type ;
//                 le run agentique d'une mission n'attend qu'une fois (la
//                 mission n'est plus en attente de plan quand il tourne).
//   Aujourd'hui : runs agentiques, jobs et runs de routines des dernières 24 h ;
//   À faire     : ceux de ces travaux qui ont échoué, à reprendre.
// Les PR ouvertes n'ont pas de source lisible : le scanner `prs` ne garde que
// des signaux en mémoire, dédupliqués à l'heure ; ses propositions arrivent
// dans « À valider ».
//
// `conversation_id` restreint la réponse aux sources liées à cette
// conversation. Runs et propositions sont filtrés par utilisateur, comme dans
// leurs propres routes. Titres = texte brut (souvent issu d'un modèle :
// UNTRUSTED), bornés ici.

import type { FastifyInstance, FastifyRequest } from "fastify";
import { db, getProject, getSetting } from "../db.ts";
import { getDailyBudgetUsd, getDailyCostUsd } from "../billing/budget.ts";
import { QUESTION_KIND } from "../questions/store.ts";
import { getRun } from "../agentic/store.ts";
import { getEngineRun } from "../engine/store.ts";
import { getVerifiedPendingPlan } from "../engine/plan_approval.ts";
import { getPendingConfirm, verifyConfirmContext, type PendingConfirm } from "../mcp/gateway/human_confirm.ts";
import { getEntry } from "../mcp/gateway/tools_registry.ts";
import { agenticFiche, enginePlanFiche, type Fiche } from "./fiche.ts";
import { parseAgentIds } from "../connectors/attribution.ts";

// `inbox` : aucun autre écran ne traite la demande, elle se décide dans « À valider ».
export type DayNav = "chats" | "engine-runs" | "agentic-runs" | "proposals" | "routines" | "telegram" | "inbox";

export interface DayItem {
  id: string;
  title: string;
  status: string;
  at: string;
  target: { nav: DayNav; conversation_id?: string };
  /** IA du registre que la source connaît (vide : sans IA identifiée). */
  agent_ids: string[];
}

export interface DayBlock {
  items: DayItem[];
  total: number;
}

export interface Day {
  ok: true;
  generated_at: string;
  to_validate: DayBlock;
  today: DayBlock;
  todo: DayBlock;
  budget: { spent_usd: number; limit_usd: number };
}

const WINDOW_MS = 24 * 3600_000;
const MAX_ITEMS = 20;
export const TITLE_MAX = 140;
const FAILED_RUNS = ["error", "max_iterations", "cost_exceeded", "guard_stopped"];
const FAILED_JOBS = ["FROZEN", "REVIEW_FAILED", "ROLLED_BACK"];
/** Approbations qui n'attendent aucune décision réelle : `smoke` = autotest Telegram (`telegram/smoke.ts`). */
const NOT_DECISIONS = ["smoke"];

type Row = Record<string, string>;
type Param = string | number;

function title(text: string | null, fallback: string): string {
  const t = (text ?? "").replace(/\s+/g, " ").trim() || fallback;
  return t.length > TITLE_MAX ? `${t.slice(0, TITLE_MAX - 1)}…` : t;
}

const marks = (list: readonly string[]): string => list.map(() => "?").join(", ");

/**
 * Ajoute à un bloc UNE catégorie déjà filtrée (finding Codex P2 : plafonner
 * avant de répartir laissait 100 runs réussis masquer une confirmation ou un
 * échec). Le total est compté à part ; les colonnes lues exposent `at`.
 */
function take(into: DayBlock, cols: string, from: string, params: Param[], map: (r: Row) => DayItem): void {
  into.total += (db.prepare(`SELECT COUNT(*) AS n ${from}`).get(...params) as { n: number }).n;
  const rows = db.prepare(`SELECT ${cols} ${from} ORDER BY at DESC LIMIT ?`).all(...params, MAX_ITEMS) as Row[];
  into.items.push(...rows.map(map));
}

function finish(b: DayBlock): DayBlock {
  b.items.sort((x, y) => y.at.localeCompare(x.at));
  return { items: b.items.slice(0, MAX_ITEMS), total: b.total };
}

export interface BuildDayOpts {
  userId: string;
  conversationId?: string;
  now: Date;
}

export function buildDay(o: BuildDayOpts): Day {
  const now = o.now.toISOString();
  const since = new Date(o.now.getTime() - WINDOW_MS).toISOString();
  const conv = o.conversationId;
  const byConv = conv ? " AND conversation_id = ?" : "";
  const convParams = conv ? [conv] : [];
  const toValidate: DayBlock = { items: [], total: 0 };
  const today: DayBlock = { items: [], total: 0 };
  const todo: DayBlock = { items: [], total: 0 };

  take(toValidate, "id, ref_id, subject, created_at AS at",
    `FROM approvals WHERE kind = ? AND status = 'pending'${conv ? " AND ref_id = ?" : ""}`, [QUESTION_KIND, ...convParams],
    (r) => ({
      id: `question:${r.id}`, title: title(r.subject, "Question"), status: "pending", at: r.at,
      target: { nav: "chats", conversation_id: r.ref_id }, agent_ids: [],
    }));
  const run = (r: Row): DayItem => ({
    id: `agentic_run:${r.id}`, title: title(r.goal, "Run agentique"), status: r.status, at: r.at,
    target: { nav: "agentic-runs" }, agent_ids: parseAgentIds(r.agent_ids_json),
  });
  const runs = `FROM agentic_runs WHERE user_id = ?${byConv}`;
  const runCols = "id, goal, status, updated_at AS at, agent_ids_json";
  // Confirmation encore décidable : `pending` et non échue (l'expiration en base est paresseuse,
  // `human_confirm.getPendingConfirm` : échue quand expires_at < maintenant).
  const live = "c.status = 'pending' AND c.expires_at >= ?";
  take(toValidate, "a.id AS id, a.goal AS goal, a.status AS status, a.updated_at AS at, a.agent_ids_json AS agent_ids_json",
    `FROM agentic_runs a JOIN tools_pending_confirm c ON c.id = a.confirm_id
      WHERE a.user_id = ?${conv ? " AND a.conversation_id = ?" : ""} AND a.status = 'needs_confirm' AND ${live}`,
    [o.userId, ...convParams, now], run);
  take(todo, runCols, `${runs} AND updated_at >= ? AND status IN (${marks(FAILED_RUNS)})`,
    [o.userId, ...convParams, since, ...FAILED_RUNS], run);
  take(today, runCols, `${runs} AND updated_at >= ? AND status NOT IN ('needs_confirm', ${marks(FAILED_RUNS)})`,
    [o.userId, ...convParams, since, ...FAILED_RUNS], run);
  // Plan de mission : l'utilisateur est celui de sa confirmation (engine_runs n'en a pas) ;
  // `pending` ou `expired` = décision encore due, `approved`/`denied`/`used` = déjà prise.
  take(toValidate,
    "r.id AS id, r.conversation_id AS conversation_id, r.goal AS goal, r.updated_at AS at, r.agent_ids_json AS agent_ids_json",
    `FROM engine_runs r JOIN tools_pending_confirm c ON c.id = r.confirm_id
      WHERE r.status = 'awaiting_plan_approval' AND c.user_id = ? AND c.status IN ('pending', 'expired')${conv ? " AND r.conversation_id = ?" : ""}`,
    [o.userId, ...convParams],
    (r) => ({
      id: `engine_plan:${r.id}`, title: title(r.goal, "Mission"), status: "awaiting_plan_approval", at: r.at,
      target: { nav: "engine-runs", conversation_id: r.conversation_id }, agent_ids: parseAgentIds(r.agent_ids_json),
    }));

  if (!conv) {
    take(toValidate, "id, subject, created_at AS at",
      `FROM approvals WHERE kind NOT IN (?, ${marks(NOT_DECISIONS)}) AND status = 'pending'`, [QUESTION_KIND, ...NOT_DECISIONS],
      (r) => ({
        id: `approval:${r.id}`, title: title(r.subject, "Approbation"), status: "pending", at: r.at,
        target: { nav: "telegram" }, agent_ids: [],
      }));
    take(toValidate, "id, title, created_at AS at, agent_ids_json",
      "FROM workflows WHERE user_id = ? AND status = 'pending_approval' AND (expires_at IS NULL OR expires_at > ?)",
      [o.userId, now],
      (r) => ({
        id: `workflow:${r.id}`, title: title(r.title, "Proposition"), status: "pending_approval", at: r.at,
        target: { nav: "proposals" }, agent_ids: parseAgentIds(r.agent_ids_json),
      }));
    // Date de la demande d'étape (la confirmation), pas celle du workflow.
    take(toValidate, "w.id AS id, w.title AS title, c.created_at AS at, w.agent_ids_json AS agent_ids_json",
      `FROM workflows w JOIN tools_pending_confirm c ON c.id = w.confirm_id WHERE w.user_id = ? AND w.status = 'paused' AND ${live}`,
      [o.userId, now],
      (r) => ({
        id: `workflow:${r.id}`, title: title(r.title, "Workflow"), status: "paused", at: r.at, target: { nav: "inbox" },
        agent_ids: parseAgentIds(r.agent_ids_json),
      }));
    // Courtier : gate éteinte, ses tables n'existent pas. Attendent une main humaine : une
    // proposition non échue (`broker.expireOverdue`) ou un effet à trancher (Refaire).
    if (getSetting("broker.enabled") === "1" && db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'broker_effects'").get()) {
      take(toValidate, "id, status, created_at AS at",
        `FROM broker_effects WHERE json_extract(origin_json, '$.user_id') = ?
          AND ((status = 'proposee' AND expires_at > ?) OR status = 'a_trancher')`,
        [o.userId, now],
        (r) => ({
          id: `broker:${r.id}`, title: "Action externe", status: r.status, at: r.at, target: { nav: "inbox" }, agent_ids: [],
        }));
    }
    const job = (r: Row): DayItem => ({
      id: `job:${r.id}`, title: title(typeof r.intent_text === "string" ? r.intent_text : null, "Job"),
      status: r.current_state, at: r.at, target: { nav: "telegram" }, agent_ids: [],
    });
    const jobCols =
      "id, current_state, updated_at AS at, CASE WHEN json_valid(intent) THEN json_extract(intent, '$.intent') END AS intent_text";
    take(todo, jobCols, `FROM jobs WHERE updated_at >= ? AND current_state IN (${marks(FAILED_JOBS)})`, [since, ...FAILED_JOBS], job);
    take(today, jobCols, `FROM jobs WHERE updated_at >= ? AND current_state NOT IN (${marks(FAILED_JOBS)})`,
      [since, ...FAILED_JOBS], job);
    const routineRun = (r: Row): DayItem => ({
      id: `routine_run:${r.id}`, title: title(r.name, "Routine"), status: r.status, at: r.at,
      target: { nav: "routines" }, agent_ids: [],
    });
    const rr = "FROM routine_runs rr JOIN routines r ON r.id = rr.routine_id WHERE rr.started_at >= ?";
    const rrCols = "rr.id AS id, rr.status AS status, COALESCE(rr.finished_at, rr.started_at) AS at, r.name AS name";
    take(todo, rrCols, `${rr} AND rr.status = 'error'`, [since], routineRun);
    take(today, rrCols, `${rr} AND rr.status <> 'error'`, [since], routineRun);
  }

  return {
    ok: true,
    generated_at: now,
    to_validate: finish(toValidate),
    today: finish(today),
    todo: finish(todo),
    budget: { spent_usd: getDailyCostUsd(), limit_usd: getDailyBudgetUsd() },
  };
}

function userIdFromReq(req: FastifyRequest): string {
  const h = req.headers["x-boby-user"];
  if (typeof h === "string" && h.length > 0) return h;
  return "bibi";
}

/**
 * Confirmation du run, montrée seulement si elle est à cet utilisateur, vise l'outil
 * mis en pause par le run et porte une signature valide : sinon ses arguments sont inconnus.
 */
function signedConfirm(id: string | null, userId: string, tool: string | null): PendingConfirm | null {
  const p = id ? getPendingConfirm(id) : null;
  if (!p || p.user_id !== userId || p.tool_id !== tool) return null;
  const args = JSON.parse(p.args_json) as Record<string, unknown>;
  return verifyConfirmContext({ args, server: p.server, conversationId: p.conversationId }, p.args_signature) ? p : null;
}

type FicheReply = { code: 200; fiche: Fiche } | { code: 403 | 404 | 409 | 422; error: string };

/** Fiche d'une demande par sa clé de `/api/day` ; seuls les runs agentiques et les plans de mission en ont une. */
export function loadFiche(key: string, userId: string): FicheReply {
  const cut = key.indexOf(":");
  const type = key.slice(0, cut);
  const id = key.slice(cut + 1);
  if (cut < 1 || !id) return { code: 404, error: "demande introuvable" };
  if (type === "agentic_run") {
    const run = getRun(id);
    if (!run) return { code: 404, error: "demande introuvable" };
    if (run.user_id !== userId) return { code: 403, error: "demande d’un autre utilisateur" };
    if (run.status !== "needs_confirm") return { code: 409, error: "cette demande n’attend plus de décision" };
    const pending = signedConfirm(run.confirm_id, userId, run.pending_tool_id);
    const tool = run.pending_tool_id;
    const entry = tool ? getEntry(tool) : null;
    return { code: 200, fiche: agenticFiche({ run, pending, capabilities: entry ? entry.capabilities : null }) };
  }
  if (type === "engine_plan") {
    const run = getEngineRun(id);
    if (!run) return { code: 404, error: "demande introuvable" };
    // Une mission n'a pas de propriétaire propre : celui de sa confirmation fait foi.
    const pending = run.confirm_id ? getPendingConfirm(run.confirm_id) : null;
    if (pending && pending.user_id !== userId) return { code: 403, error: "demande d’un autre utilisateur" };
    if (run.status !== "awaiting_plan_approval") return { code: 409, error: "cette demande n’attend plus de décision" };
    const project = run.project_id ? getProject(run.project_id) : null;
    return { code: 200, fiche: enginePlanFiche({
      run, project_name: project ? project.name : null, plan: getVerifiedPendingPlan(run, userId),
      estimated_cost: pending ? pending.estimated_cost : null,
    }) };
  }
  return { code: 422, error: "fiche non disponible pour ce type" };
}

export function registerDayRoutes(app: FastifyInstance): void {
  app.get("/api/day", async (req, reply) => {
    const q = req.query as { conversation_id?: unknown };
    const c = q.conversation_id;
    if (c !== undefined && !(typeof c === "string" && c.length > 0 && c.length <= 128)) {
      return reply.code(400).send({ ok: false, error: "conversation_id : 1 à 128 caractères" });
    }
    return buildDay({ userId: userIdFromReq(req), conversationId: c as string | undefined, now: new Date() });
  });
  app.get("/api/day/fiche/:key", async (req, reply) => {
    const key = (req.params as { key?: string }).key ?? "";
    const r = loadFiche(key, userIdFromReq(req));
    if (r.code !== 200) return reply.code(r.code).send({ ok: false, error: r.error });
    return { ok: true, fiche: r.fiche };
  });
}
