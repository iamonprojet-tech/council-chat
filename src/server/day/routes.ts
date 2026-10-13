// Spec 019 PR 3 — « Ma journée » : GET /api/day, sous l'auth session globale.
//
// Lecture seule : agrège des sources EXISTANTES, sans rien écrire ni appeler
// d'IA ou de sous-processus.
//   À valider   : questions à l'humain, approbations Telegram, runs agentiques en
//                 pause `needs_confirm`, propositions `pending_approval`, plans
//                 de mission à valider ;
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
import { db } from "../db.ts";
import { getDailyBudgetUsd, getDailyCostUsd } from "../billing/budget.ts";
import { QUESTION_KIND } from "../questions/store.ts";

export type DayNav = "chats" | "engine-runs" | "agentic-runs" | "proposals" | "routines" | "telegram";

export interface DayItem {
  id: string;
  title: string;
  status: string;
  at: string;
  target: { nav: DayNav; conversation_id?: string };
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
const SOURCE_LIMIT = 100;
export const TITLE_MAX = 140;
const FAILED_RUNS: ReadonlySet<string> = new Set(["error", "max_iterations", "cost_exceeded", "guard_stopped"]);
const FAILED_JOBS: ReadonlySet<string> = new Set(["FROZEN", "REVIEW_FAILED", "ROLLED_BACK"]);

type Row = Record<string, string>;

function rows(sql: string, ...params: Array<string | number>): Row[] {
  return db.prepare(sql).all(...params) as Row[];
}

function title(text: string | null, fallback: string): string {
  const t = (text ?? "").replace(/\s+/g, " ").trim() || fallback;
  return t.length > TITLE_MAX ? `${t.slice(0, TITLE_MAX - 1)}…` : t;
}

function block(items: DayItem[]): DayBlock {
  items.sort((a, b) => b.at.localeCompare(a.at));
  return { items: items.slice(0, MAX_ITEMS), total: items.length };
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
  const toValidate: DayItem[] = [];
  const today: DayItem[] = [];
  const todo: DayItem[] = [];

  for (const r of rows(
    `SELECT id, ref_id, subject, created_at FROM approvals WHERE kind = ? AND status = 'pending'${conv ? " AND ref_id = ?" : ""}
     ORDER BY created_at DESC LIMIT ?`,
    QUESTION_KIND, ...convParams, SOURCE_LIMIT,
  )) {
    toValidate.push({
      id: `question:${r.id}`, title: title(r.subject, "Question"), status: "pending", at: r.created_at,
      target: { nav: "chats", conversation_id: r.ref_id },
    });
  }
  for (const r of rows(
    `SELECT id, goal, status, updated_at FROM agentic_runs WHERE user_id = ?${byConv}
     AND (status = 'needs_confirm' OR updated_at >= ?) ORDER BY updated_at DESC LIMIT ?`,
    o.userId, ...convParams, since, SOURCE_LIMIT,
  )) {
    const item: DayItem = {
      id: `agentic_run:${r.id}`, title: title(r.goal, "Run agentique"), status: r.status, at: r.updated_at,
      target: { nav: "agentic-runs" },
    };
    (r.status === "needs_confirm" ? toValidate : FAILED_RUNS.has(r.status) ? todo : today).push(item);
  }
  for (const r of rows(
    `SELECT id, conversation_id, goal, updated_at FROM engine_runs WHERE status = 'awaiting_plan_approval'${byConv}
     ORDER BY updated_at DESC LIMIT ?`,
    ...convParams, SOURCE_LIMIT,
  )) {
    toValidate.push({
      id: `engine_plan:${r.id}`, title: title(r.goal, "Mission"), status: "awaiting_plan_approval", at: r.updated_at,
      target: { nav: "engine-runs", conversation_id: r.conversation_id },
    });
  }

  if (!conv) {
    for (const r of rows(
      "SELECT id, subject, created_at FROM approvals WHERE kind <> ? AND status = 'pending' ORDER BY created_at DESC LIMIT ?",
      QUESTION_KIND, SOURCE_LIMIT,
    )) {
      toValidate.push({
        id: `approval:${r.id}`, title: title(r.subject, "Approbation"), status: "pending", at: r.created_at,
        target: { nav: "telegram" },
      });
    }
    for (const r of rows(
      `SELECT id, title, created_at FROM workflows WHERE user_id = ? AND status = 'pending_approval'
       AND (expires_at IS NULL OR expires_at > ?) ORDER BY created_at DESC LIMIT ?`,
      o.userId, now, SOURCE_LIMIT,
    )) {
      toValidate.push({
        id: `workflow:${r.id}`, title: title(r.title, "Proposition"), status: "pending_approval", at: r.created_at,
        target: { nav: "proposals" },
      });
    }
    for (const r of rows(
      `SELECT id, current_state, updated_at,
         CASE WHEN json_valid(intent) THEN json_extract(intent, '$.intent') END AS intent_text
       FROM jobs WHERE updated_at >= ? ORDER BY updated_at DESC LIMIT ?`,
      since, SOURCE_LIMIT,
    )) {
      const text = typeof r.intent_text === "string" ? r.intent_text : null;
      (FAILED_JOBS.has(r.current_state) ? todo : today).push({
        id: `job:${r.id}`, title: title(text, "Job"), status: r.current_state, at: r.updated_at,
        target: { nav: "telegram" },
      });
    }
    for (const r of rows(
      `SELECT rr.id, rr.status, COALESCE(rr.finished_at, rr.started_at) AS at, r.name
       FROM routine_runs rr JOIN routines r ON r.id = rr.routine_id
       WHERE rr.started_at >= ? ORDER BY rr.started_at DESC LIMIT ?`,
      since, SOURCE_LIMIT,
    )) {
      (r.status === "error" ? todo : today).push({
        id: `routine_run:${r.id}`, title: title(r.name, "Routine"), status: r.status, at: r.at,
        target: { nav: "routines" },
      });
    }
  }

  return {
    ok: true,
    generated_at: now,
    to_validate: block(toValidate),
    today: block(today),
    todo: block(todo),
    budget: { spent_usd: getDailyCostUsd(), limit_usd: getDailyBudgetUsd() },
  };
}

function userIdFromReq(req: FastifyRequest): string {
  const h = req.headers["x-boby-user"];
  if (typeof h === "string" && h.length > 0) return h;
  return "bibi";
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
}
