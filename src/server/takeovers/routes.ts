// « Je le fais moi-même » : une demande en attente quitte la file de l'IA et
// devient « pris en charge par vous », puis l'utilisateur dit l'avoir faite.
//   POST /api/takeovers {item_key, confirm_id?} → retire la demande par le mécanisme
//                                      de son type, puis enregistre la prise en charge
//                                      (409 si la confirmation affichée a changé) ;
//   GET  /api/takeovers?status=…     → prises en charge de l'utilisateur ;
//   POST /api/takeovers/:id/done     → « C'est fait » (aucun résultat enregistré).
// Vérification, enregistrement puis retrait dans UNE transaction, sans attente
// entre les deux : si le retrait échoue, rien n'est enregistré, et deux
// demandes simultanées ne produisent qu'un seul effet. Le retrait vient en
// dernier, et les journaux fichier (dont celui des workflows écrit par
// `cancel()`) ne sont écrits qu'après le COMMIT.

import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { beginAuditJsonlBuffering, db, discardAuditJsonlBuffer, flushAuditJsonlBuffer, insertAuditEvent } from "../db.ts";
import { abortRunIfStatus, getRun } from "../agentic/store.ts";
import { isRunActive } from "../agentic/active_runs.ts";
import { getPendingConfirm, revokeConfirm } from "../mcp/gateway/human_confirm.ts";
import { cancel } from "../workflows/executor.ts";
import { expireOldProposals, getWorkflow, updateWorkflow } from "../workflows/store.ts";
import { syncLinkedProjectsForWorkflow } from "../projects/lifecycle.ts";
import { decidePlan } from "../engine/plan_approval.ts";
import { getEngineRun, updateEngineRun } from "../engine/store.ts";
import { TITLE_MAX } from "../day/routes.ts";

export const TAKEN_REASON = "pris en charge par l'utilisateur";

export interface Takeover {
  id: string;
  item_key: string;
  kind: string;
  source_id: string;
  title: string;
  status: "taken" | "done";
  taken_at: string;
  done_at: string | null;
}

class Refusal extends Error {
  readonly code: number;
  readonly taken: boolean;
  constructor(code: number, message: string, taken = false) {
    super(message);
    this.code = code;
    this.taken = taken;
  }
}

function refuse(code: number, message: string, taken = false): never {
  throw new Refusal(code, message, taken);
}

// Une question ou une approbation Telegram attend une réponse de l'utilisateur
// lui-même ; l'effet du courtier exige session interactive, origine, CSRF et
// empreinte affichée (routes du courtier) : aucun retrait propre d'ici.
const EXCLUDED: Record<string, string> = {
  question: "une question attend votre réponse : elle ne se prend pas en charge",
  approval: "une approbation Telegram se décide sur Telegram",
  broker: "une action externe du courtier se refuse depuis son aperçu",
};

interface Withdrawal {
  title: string;
  /** Retrait effectif ; lève une Refusal (transaction annulée) s'il n'a pas lieu. */
  run: () => void;
  after?: () => void;
}

const GONE = "demande plus en attente";
const CHANGED = "demande changée depuis son affichage : relisez-la";

/** La confirmation affichée (si le client l'envoie) doit être celle en attente ; "" = aucune (proposition). */
function assertShown(shown: string | undefined, current: string | null): void {
  if (shown !== undefined && shown !== (current ?? "")) refuse(409, CHANGED);
}

/** Vérifie que la demande est encore en attente et à l'utilisateur, et prépare son retrait de la file de l'IA. */
const WITHDRAW: Record<string, (id: string, user: string, shown: string | undefined) => Withdrawal> = {
  // Run en pause : arrêt de la route d'arrêt (atomique), validation refusée même déjà accordée.
  agentic_run(id, user, shown) {
    const run = getRun(id) ?? refuse(404, "run introuvable");
    if (run.user_id !== user) refuse(403, "run appartient à un autre utilisateur");
    if (run.status !== "needs_confirm" || isRunActive(id)) refuse(409, GONE);
    assertShown(shown, run.confirm_id);
    return {
      title: run.goal,
      run: () => {
        if (!abortRunIfStatus(id, "needs_confirm", TAKEN_REASON)) refuse(409, GONE);
        if (run.confirm_id) revokeConfirm(run.confirm_id, run.user_id);
      },
    };
  },
  // Proposition ou étape à confirmer : arrêt du workflow (validation pendante refusée).
  workflow(id, user, shown) {
    expireOldProposals();
    const wf = getWorkflow(id) ?? refuse(404, "workflow introuvable");
    if (wf.user_id !== user) refuse(403, "workflow appartient à un autre utilisateur");
    const waiting = wf.status === "pending_approval" || (wf.status === "paused" && wf.confirm_id !== null);
    if (!waiting) refuse(409, GONE);
    assertShown(shown, wf.status === "paused" ? wf.confirm_id : null);
    return {
      title: wf.title,
      run: () => {
        if (!cancel(id)) refuse(409, GONE);
        updateWorkflow(id, { error: TAKEN_REASON });
      },
      after: () => syncLinkedProjectsForWorkflow(getWorkflow(id) ?? wf),
    };
  },
  // Plan de mission : refus du plan (la mission ne s'exécute pas).
  engine_plan(id, user, shown) {
    const run = getEngineRun(id) ?? refuse(404, "mission introuvable");
    const confirm = run.confirm_id ? getPendingConfirm(run.confirm_id) : null;
    if (confirm && confirm.user_id !== user) refuse(403, "mission appartient à un autre utilisateur");
    if (run.status !== "awaiting_plan_approval" || !confirm) refuse(409, GONE);
    assertShown(shown, run.confirm_id);
    return {
      title: run.goal,
      run: () => {
        const res = decidePlan(run, user, "denied");
        // Confirmation expirée : la mission attend une réémission ; elle est close comme un refus.
        if (!res.ok && !res.expiredReissuable) refuse(409, res.error ?? GONE);
        if (res.ok) updateEngineRun(id, { error: TAKEN_REASON });
        else {
          updateEngineRun(id, { status: "error", error: TAKEN_REASON, finished_at: new Date().toISOString() });
          insertAuditEvent("engine.plan.denied", "takeovers", { run_id: id, confirm_id: run.confirm_id, expired: true });
        }
      },
    };
  },
};

function inTransaction<T>(fn: () => T): T {
  beginAuditJsonlBuffering();
  try {
    db.exec("BEGIN IMMEDIATE");
    const result = fn();
    db.exec("COMMIT");
    flushAuditJsonlBuffer();
    return result;
  } finally {
    if (db.isTransaction) db.exec("ROLLBACK");
    discardAuditJsonlBuffer();
  }
}

const COLS = "id, item_key, kind, source_id, title, status, taken_at, done_at";

function getTakeover(id: string): (Takeover & { user_id: string }) | undefined {
  return db.prepare(`SELECT ${COLS}, user_id FROM human_takeovers WHERE id = ?`).get(id) as (Takeover & { user_id: string }) | undefined;
}

function title(text: string): string {
  const t = text.replace(/\s+/g, " ").trim() || "Demande";
  return t.length > TITLE_MAX ? `${t.slice(0, TITLE_MAX - 1)}…` : t;
}

function userIdFromReq(req: FastifyRequest): string {
  const h = req.headers["x-boby-user"];
  if (typeof h === "string" && h.length > 0) return h;
  return "bibi";
}

export function registerTakeoverRoutes(app: FastifyInstance): void {
  app.post("/api/takeovers", async (req, reply) => {
    const body = (req.body ?? {}) as { item_key?: unknown; confirm_id?: unknown };
    const key = body.item_key;
    if (body.confirm_id !== undefined && typeof body.confirm_id !== "string") {
      return reply.code(400).send({ ok: false, error: "confirm_id : chaîne attendue" });
    }
    const shown = body.confirm_id;
    const cut = typeof key === "string" && key.length <= 300 ? key.indexOf(":") : -1;
    if (typeof key !== "string" || cut < 1 || cut === key.length - 1) {
      return reply.code(400).send({ ok: false, error: "item_key attendu : <type>:<id>" });
    }
    const kind = key.slice(0, cut);
    const sourceId = key.slice(cut + 1);
    if (EXCLUDED[kind]) return reply.code(422).send({ ok: false, error: EXCLUDED[kind] });
    const withdraw = WITHDRAW[kind];
    if (!withdraw) return reply.code(400).send({ ok: false, error: `type de demande inconnu : ${kind}` });
    const user = userIdFromReq(req);
    try {
      const { takeover, after } = inTransaction(() => {
        if (db.prepare("SELECT 1 FROM human_takeovers WHERE item_key = ? AND status = 'taken'").get(key)) {
          refuse(409, "déjà pris en charge", true);
        }
        const w = withdraw(sourceId, user, shown);
        const t: Takeover = {
          id: randomUUID(), item_key: key, kind, source_id: sourceId, title: title(w.title),
          status: "taken", taken_at: new Date().toISOString(), done_at: null,
        };
        db.prepare(`INSERT INTO human_takeovers (${COLS}, user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(t.id, t.item_key, t.kind, t.source_id, t.title, t.status, t.taken_at, t.done_at, user);
        insertAuditEvent("takeover.taken", "takeovers", { takeover_id: t.id, item_key: key, user_id: user });
        w.run();
        return { takeover: t, after: w.after };
      });
      after?.();
      return reply.code(201).send({ ok: true, takeover });
    } catch (err) {
      if (err instanceof Refusal) {
        return reply.code(err.code).send({ ok: false, error: err.message, ...(err.taken ? { already_taken: true } : {}) });
      }
      throw err;
    }
  });

  app.get("/api/takeovers", async (req, reply) => {
    const status = (req.query as { status?: unknown }).status;
    if (status !== undefined && status !== "taken" && status !== "done") {
      return reply.code(400).send({ ok: false, error: "status : taken ou done" });
    }
    const rows = db.prepare(
      `SELECT ${COLS} FROM human_takeovers WHERE user_id = ?${status ? " AND status = ?" : ""} ORDER BY taken_at DESC LIMIT 200`,
    ).all(...[userIdFromReq(req), ...(status ? [status] : [])]) as unknown as Takeover[];
    return { ok: true, takeovers: rows };
  });

  app.post("/api/takeovers/:id/done", async (req, reply) => {
    const id = (req.params as { id?: string }).id ?? "";
    const row = getTakeover(id);
    if (!row) return reply.code(404).send({ ok: false, error: "prise en charge introuvable" });
    const user = userIdFromReq(req);
    if (row.user_id !== user) return reply.code(403).send({ ok: false, error: "prise en charge d'un autre utilisateur" });
    // Passage à `done` et son audit validés ensemble.
    const changed = inTransaction(() => {
      const res = db.prepare("UPDATE human_takeovers SET status = 'done', done_at = ? WHERE id = ? AND status = 'taken'")
        .run(new Date().toISOString(), id);
      if (Number(res.changes) !== 1) return false;
      insertAuditEvent("takeover.done", "takeovers", { takeover_id: id, item_key: row.item_key, user_id: user });
      return true;
    });
    if (!changed) return reply.code(409).send({ ok: false, error: "déjà fait" });
    const { user_id: _u, ...takeover } = getTakeover(id)!;
    return { ok: true, takeover };
  });
}
