// P1 v1 (frontier) — Routes de la boucle agentique.
//
//   POST /api/agentic/run              → lance un run (gated agentic.loop.enabled,
//                                         test_mode=dry-run mocké). Persiste le run.
//   GET  /api/agentic/runs             → liste les runs de l'utilisateur (panneau).
//   GET  /api/agentic/runs/:id         → un run + sa trace d'events.
//   POST /api/agentic/runs/:id/approve → L1.2 : approuve/refuse une pause
//                                         needs_confirm et REPREND la boucle.
//   POST /api/agentic/runs/:id/stop    → arrête un run (en vol, en pause ou
//                                         orphelin) ; compte rendu commun.
//   POST /api/agentic/runs/:id/reissue-confirm → S.1 : réémet une confirmation
//                                         expirée (nouvel id), sans reprendre.
//
// Gated par le setting `agentic.loop.enabled` (défaut OFF) pour le lancement
// live. Tant qu'OFF, seul `test_mode=true` est accepté (dry-run, zéro side-effect).

import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { randomUUID } from "node:crypto";
import {
  runAgenticLoop,
  resumeAgenticLoop,
  DEFAULT_MAX_ITERATIONS,
  type LoopDispatchFn,
} from "./loop.ts";
import { resolveDriver, resolvePersistedDriver, SimulationToolDriver } from "./driver.ts";
import { enableAgenticToolServers } from "./enable_servers.ts";
import { isAgenticLoopEnabled } from "./config.ts";
import {
  abortRunIfStatus,
  appendApprovalReceipt,
  claimPausedRun,
  countRuns,
  createRun,
  getLatestApprovalReceipt,
  getRun,
  listRuns,
  listDoneActions,
  listEvents,
  rebindPausedRunConfirm,
  updateRun,
  type AgenticRunRow,
} from "./store.ts";
import { dbRecorder } from "./run_recorder.ts";
import { recordAgenticResume } from "./orchestrator_glue.ts";
import { getGuardSettings } from "../guard/config.ts";
import { verifiedConfirmActionSha256, decideConfirm, getPendingConfirm, isConfirmReissuable, reissueExpiredConfirm, revokeConfirm } from "../mcp/gateway/human_confirm.ts";
import { normalizeApprovalDecision } from "../approval_decision.ts";
import { bindRunToolResults } from "./tool_result_store.ts";
import { abortActiveRun, isRunActive } from "./active_runs.ts";
import { getConversation, insertAuditEvent } from "../db.ts";
import { getEngineRun } from "../engine/store.ts";
import { waitAtMost, type StopReport } from "../stop_report.ts";
import { decisionEffectState } from "../effect_log.ts";
import { budgetRefusal } from "../billing/budget.ts";

const TERMINAL_RUN_STATUSES: ReadonlySet<string> = new Set([
  "done", "max_iterations", "aborted", "error", "cost_exceeded", "guard_stopped",
]);

// Définitions déplacées dans ./enable_servers.ts — le tour agentique lancé
// depuis le chat en a besoin sans importer ce module de routes. Ré-exporté ici
// pour ne pas casser les appelants existants.
export { enableAgenticToolServers };

function userIdFromReq(req: FastifyRequest): string {
  const h = req.headers["x-boby-user"];
  if (typeof h === "string" && h.length > 0) return h;
  return "bibi";
}

// Dry-run : on n'exécute aucun outil réel, on renvoie un résultat synthétique
// que le modèle observe. Permet de voir le PLAN d'actions sans side-effect.
const mockDispatch: LoopDispatchFn = async (tool_id, args) => ({
  ok: true,
  data: { mock: true, tool_id, echoed_args: args, note: "test_mode dry-run (aucun appel réel)" },
});

/**
 * Action en attente telle que l'accord la lie (outil, arguments, serveur) et son
 * empreinte ; `null` si sa confirmation n'est plus en attente.
 */
function pendingAction(confirm_id: string | null): Record<string, unknown> {
  const c = confirm_id ? getPendingConfirm(confirm_id) : null;
  // S.1 : expirée = à renouveler (POST …/reissue-confirm), plus décidable telle quelle.
  const hash = c?.status === "pending" ? verifiedConfirmActionSha256(c) : null;
  if (!c || !hash) {
    // Réémission vouée à l'échec (confirmation antérieure ou altérée) : pas annoncée.
    return { action_sha256: null, pending_action: null, confirm_reissue_available: isConfirmReissuable(c) };
  }
  return {
    action_sha256: hash,
    pending_action: { tool_id: c.tool_id, args_json: c.args_json, server: c.server ?? null },
    confirm_reissue_available: false,
  };
}

/** Vue allégée pour le listing (sans messages/pending, potentiellement lourds). */
function toSummary(r: AgenticRunRow): Record<string, unknown> {
  const approval = getLatestApprovalReceipt(r.id);
  const mission = r.conversation_id.startsWith("engine:") ? getEngineRun(r.conversation_id.slice(7)) : null;
  return {
    id: r.id,
    conversation_id: r.conversation_id,
    // Les enfants utilisent une conversation technique, sans ligne dans conversations.
    project_id: mission ? (mission.user_id === r.user_id ? mission.project_id : null) : getConversation(r.conversation_id)?.project_id ?? null,
    goal: r.goal,
    model: r.model,
    agent_ids: r.agent_ids,
    status: r.status,
    pending_tool_id: r.pending_tool_id,
    confirm_id: r.confirm_id,
    ...pendingAction(r.confirm_id),
    iterations: r.iterations,
    tool_calls: r.tool_calls,
    test_mode: r.test_mode,
    final_text: r.final_text,
    error: r.error,
    // Spec 007 — badge palier + motif du garde-fou.
    guard_level: r.guard_level,
    guard_reason: r.guard_reason,
    // Coût cumulé à la dernière pause ou en fin de run ; null = non mesuré.
    cost_usd: r.cost_usd,
    cost_kind: r.cost_kind,
    created_at: r.created_at,
    updated_at: r.updated_at,
    finished_at: r.finished_at,
    approval_receipt: approval ? { ...approval, status: r.status } : null,
  };
}

export function registerAgenticRoutes(app: FastifyInstance): void {
  app.get("/api/agentic/runs/:id/results", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const { id } = req.params as { id: string };
    const run = getRun(id);
    if (!run) return reply.code(404).send({ ok: false, error: "Run introuvable" });
    if (run.user_id !== userIdFromReq(req)) return reply.code(403).send({ ok: false, error: "Accès refusé" });
    return { ok: true, results: bindRunToolResults(run.id, run.user_id, run.conversation_id).list() };
  });
  app.get("/api/agentic/runs/:id/results/:resultId", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const { id, resultId } = req.params as { id: string; resultId: string };
    const run = getRun(id);
    if (!run) return reply.code(404).send({ ok: false, error: "Run introuvable" });
    if (run.user_id !== userIdFromReq(req)) return reply.code(403).send({ ok: false, error: "Accès refusé" });
    const query = req.query as { offset?: string; length?: string; query?: string };
    const result = bindRunToolResults(run.id, run.user_id, run.conversation_id).read({
      result_id: resultId, offset: query.offset === undefined ? 0 : Number(query.offset),
      length: query.length === undefined ? 1000 : Number(query.length), query: query.query,
    });
    return reply.code(result.ok ? 200 : 400).send(result);
  });
  app.post("/api/agentic/run", async (req: FastifyRequest, reply: FastifyReply) => {
    const b = (req.body ?? {}) as { goal?: string; test_mode?: boolean; max_iterations?: number };
    if (typeof b.goal !== "string" || b.goal.trim().length === 0) {
      return reply.code(400).send({ ok: false, error: "goal requis" });
    }
    const test_mode = b.test_mode === true;
    if (!isAgenticLoopEnabled() && !test_mode) {
      return reply.code(403).send({
        ok: false,
        error:
          "boucle agentique désactivée (agentic.loop.enabled=false). " +
          "Passe test_mode=true pour un dry-run, ou active le flag (décision Bibi).",
      });
    }

    const refusal = test_mode ? null : budgetRefusal();
    if (refusal) return reply.code(429).send({ ok: false, error: refusal });

    const driver = test_mode ? new SimulationToolDriver() : resolveDriver();
    if (!driver) {
      return reply.code(503).send({
        ok: false,
        error: "aucune clé OPENROUTER_API_KEY — driver agentique indisponible.",
      });
    }

    const user_id = userIdFromReq(req);
    const conversation_id = `agentic:${randomUUID()}`;
    const maxIterations =
      typeof b.max_iterations === "number" ? Math.max(1, Math.min(20, b.max_iterations)) : undefined;

    // Active les serveurs d'outils pour la conv (sinon tous les appels sont
    // refusés). Inutile en test_mode (dispatch mocké, aucun side-effect).
    if (!test_mode) enableAgenticToolServers(conversation_id);

    // L1.3 — persiste le run (trace + reprise éventuelle).
    const run = createRun({ user_id, conversation_id, goal: b.goal, model: driver.model, driver_identity: driver.identity, test_mode });

    const result = await runAgenticLoop({
      goal: b.goal,
      user_id,
      conversation_id,
      driver,
      maxIterations,
      test_mode,
      dispatch: test_mode ? mockDispatch : undefined,
      recorder: dbRecorder(run.id),
    });

    return reply.send({ ...result, run_id: run.id, conversation_id, model: driver.model, simulation: test_mode });
  });

  // L1.3 — listing des runs (panneau cockpit "Agentic Runs").
  app.get("/api/agentic/runs", async (req: FastifyRequest, reply: FastifyReply) => {
    const q = req.query as { limit?: string; offset?: string; status?: string };
    const limit = q.limit ? Math.max(1, Math.min(500, Number(q.limit) || 50)) : 50;
    const offset = q.offset ? Math.max(0, Number(q.offset) || 0) : 0;
    // Statut filtré en SQL (P2 #35). Une valeur inconnue ne renvoie simplement
    // aucun run — pas d'erreur, le panneau affiche son état vide.
    const status = typeof q.status === "string" && q.status !== "" ? q.status : undefined;
    const userId = userIdFromReq(req);
    const runs = listRuns(userId, limit, { offset, status }).map(toSummary);
    const total = countRuns(userId, status);
    // Le plafond d'itérations n'était exposé nulle part : un run mourait en
    // « plafond itérations » sans que l'UI puisse dire à combien
    // (audit UI 2026-08-10, P4 #26).
    return reply.send({
      ok: true,
      runs,
      total,
      offset,
      limit,
      default_max_iterations: DEFAULT_MAX_ITERATIONS,
      // Spec 007 — réglages effectifs du garde-fou (défauts appliqués).
      guard_defaults: getGuardSettings(),
    });
  });

  app.get("/api/agentic/runs/:id", async (req: FastifyRequest, reply: FastifyReply) => {
    const id = (req.params as { id?: string }).id ?? "";
    const run = getRun(id);
    if (!run) return reply.code(404).send({ ok: false, error: "run introuvable" });
    if (run.user_id !== userIdFromReq(req)) {
      return reply.code(403).send({ ok: false, error: "run appartient à un autre utilisateur" });
    }
    return reply.send({ ok: true, run: toSummary(run), events: listEvents(id) });
  });

  // Arrêt d'un run. En vol dans ce processus : abort de son signal, puis
  // attente bornée de la frontière (un appel d'outil déjà parti n'est pas
  // interrompu, la boucle s'arrête juste après). En pause : rien ne tourne,
  // arrêt atomique + validation pendante refusée (plus aucune reprise).
  // `running` sans exécution ici (orphelin) : clos avec une erreur explicite.
  app.post("/api/agentic/runs/:id/stop", async (req: FastifyRequest, reply: FastifyReply) => {
    const id = (req.params as { id?: string }).id ?? "";
    const run = getRun(id);
    if (!run) return reply.code(404).send({ ok: false, error: "run introuvable" });
    if (run.user_id !== userIdFromReq(req)) {
      return reply.code(403).send({ ok: false, error: "run appartient à un autre utilisateur" });
    }
    if (!isRunActive(id) && TERMINAL_RUN_STATUSES.has(run.status)) {
      return reply.code(409).send({ ok: false, error: "run déjà terminé", status: run.status });
    }

    const inFlight = abortActiveRun(id);
    if (inFlight) await waitAtMost(inFlight);

    // Relu APRÈS l'attente : la boucle a pu se mettre en pause entre-temps.
    const current = getRun(id) ?? run;
    if (!isRunActive(id)) {
      if (current.status === "needs_confirm") {
        const stopped = abortRunIfStatus(id, "needs_confirm", "arrêté par l'utilisateur pendant l'attente de validation");
        if (stopped && current.confirm_id) revokeConfirm(current.confirm_id, current.user_id);
      } else if (current.status === "running") {
        abortRunIfStatus(id, "running", "aucune exécution en cours trouvée : run arrêté sans reprise possible");
      }
    }

    const final = getRun(id) ?? current;
    const status = final.status;
    // Coût persisté par la boucle (en cours, à la pause, au terminal) ; null = non mesuré.
    const cost_usd = final.cost_usd;
    const confirmed = TERMINAL_RUN_STATUSES.has(status) && !isRunActive(id);
    insertAuditEvent("agentic.stop", "agentic", {
      run_id: id, previous_status: run.status, in_flight: inFlight !== null, status, confirmed, cost_usd,
    });
    const body: StopReport = {
      ok: true, kind: "agentic_run", id, status, confirmed, done_actions: listDoneActions(id), cost_usd,
    };
    return reply.code(confirmed ? 200 : 202).send(body);
  });

  // S.1 — réémet la confirmation expirée d'un run en pause, à l'identique et
  // sous un nouvel identifiant. Ne reprend rien : la nouvelle confirmation
  // attend un accord explicite (…/approve avec son confirm_id et son empreinte).
  app.post("/api/agentic/runs/:id/reissue-confirm", async (req: FastifyRequest, reply: FastifyReply) => {
    const id = (req.params as { id?: string }).id ?? "";
    const b = (req.body ?? {}) as { confirm_id?: unknown };
    const user_id = userIdFromReq(req);
    const run = getRun(id);
    if (!run) return reply.code(404).send({ ok: false, error: "run introuvable" });
    if (run.user_id !== user_id) {
      return reply.code(403).send({ ok: false, error: "run appartient à un autre utilisateur" });
    }
    if (run.status !== "needs_confirm" || !run.confirm_id) {
      return reply.code(400).send({ ok: false, code: "RUN_NOT_PAUSED", error: `run status=${run.status} sans pause à renouveler` });
    }
    const previous = run.confirm_id;
    if (b.confirm_id !== previous) {
      return reply.code(409).send({ ok: false, code: "CONFIRM_STALE", error: "La confirmation affichée n'est plus celle du run : relisez l'action." });
    }
    const r = reissueExpiredConfirm(previous, user_id, run.pending_tool_id, (fresh) => rebindPausedRunConfirm(id, previous, fresh.id));
    if (!r.ok) return reply.code(409).send({ ok: false, code: r.code, error: r.error });
    insertAuditEvent("agentic.confirm_reissued", "agentic", { run_id: id, previous_confirm_id: previous, confirm_id: r.confirm.id });
    return reply.send({ ok: true, previous_confirm_id: previous, run: toSummary(getRun(id) ?? run) });
  });

  // L1.2 — approuve/refuse une pause needs_confirm et REPREND la boucle.
  app.post("/api/agentic/runs/:id/approve", async (req: FastifyRequest, reply: FastifyReply) => {
    const id = (req.params as { id?: string }).id ?? "";
    const b = (req.body ?? {}) as {
      decision?: "approved" | "denied" | "approve" | "reject";
      confirm_id?: unknown;
      action_sha256?: unknown;
      strict?: unknown;
    };
    const user_id = userIdFromReq(req);

    const run = getRun(id);
    if (!run) return reply.code(404).send({ ok: false, error: "run introuvable" });
    if (run.user_id !== user_id) {
      return reply.code(403).send({ ok: false, error: "run appartient à un autre utilisateur" });
    }
    if (b.strict !== undefined && typeof b.strict !== "boolean") {
      return reply.code(400).send({ ok: false, code: "INVALID_STRICT", error: "strict : booléen attendu" });
    }
    if (run.status !== "needs_confirm" || !run.confirm_id || !run.pending || !run.pending_tool_id) {
      return reply.code(400).send({
        ok: false,
        code: "RUN_NOT_PAUSED",
        error: `run status=${run.status} sans pause à approuver`,
      });
    }

    // FAIL-CLOSED (fix audit) : helper partagé — n'approuve que sur "approved"/
    // "approve" explicite (avant : tout sauf "denied"/"reject" → approved, donc
    // un POST vide reprenait une action high-risk en pause).
    const decision = normalizeApprovalDecision(b.decision);

    // Résout le driver AVANT de consommer le confirm (fix audit) : la reprise
    // (approuvée comme refusée) a besoin du driver. Si on consommait le confirm
    // d'abord puis tombait en 503 driver, le retry échouerait en "already
    // approved" et le run resterait coincé en needs_confirm. Check instantané
    // (env), aucune dépendance à l'état du run.
    if (!run.driver_identity || run.driver_identity.model !== run.model) {
      return reply.code(409).send({ ok: false, error: "Identité du moteur absente ou incohérente : reprise refusée. Créez un nouveau run." });
    }
    const driver = resolvePersistedDriver(run.driver_identity);
    if (!driver) {
      return reply.code(503).send({ ok: false, error: "Configuration du moteur absente ou modifiée : reprise refusée. Rétablis la configuration approuvée ou crée un nouveau run." });
    }

    // Accord lié à l'action vue : approuver exige la confirmation affichée et
    // l'empreinte de son action (outil, arguments, serveur). Un refus n'exécute
    // rien : accepté sans elles (anciens clients), vérifié si elles sont fournies.
    // S.2 — `strict: true` (nouveaux écrans) les exige aussi pour le refus.
    if (b.strict === true || decision === "approved" || b.confirm_id !== undefined || b.action_sha256 !== undefined) {
      if (b.confirm_id !== run.confirm_id) {
        return reply.code(409).send({ ok: false, code: "CONFIRM_STALE", error: "La confirmation affichée n'est plus celle du run : relisez l'action avant de décider." });
      }
      const shown = getPendingConfirm(run.confirm_id);
      if (!shown || shown.status !== "pending") {
        return reply.code(409).send({ ok: false, code: "CONFIRM_CLOSED", error: `Cette action n'attend plus de décision (${shown?.status ?? "introuvable"}) : elle a expiré ou a déjà été traitée.` });
      }
      const hash = verifiedConfirmActionSha256(shown);
      const refusalWithoutDetails = decision === "denied" && b.strict !== true && hash === null && b.action_sha256 == null;
      if (!refusalWithoutDetails && (!hash || b.action_sha256 !== hash)) {
        return reply.code(409).send({ ok: false, code: "ACTION_CHANGED", error: "L'action a changé depuis son affichage : relisez-la avant de décider." });
      }
    }

    // Consomme le pending_confirm (state machine human-confirm) — même API que
    // /api/workflows/:id/approve.
    const dec = decideConfirm(run.confirm_id, user_id, decision, typeof b.action_sha256 === "string" ? b.action_sha256 : undefined);
    if (!dec.ok) {
      return reply.code(409).send({ ok: false, code: "CONFIRM_CLOSED", error: `Cette action n'attend plus de décision (${dec.error}) : elle a expiré ou a déjà été traitée.`, final: dec.final });
    }
    // Sans double exécution : un seul appelant fait passer le run en reprise.
    if (!claimPausedRun(run.id, run.confirm_id)) {
      return reply.code(409).send({ ok: false, code: "RUN_NOT_PAUSED", error: "Ce run n'attend plus cet accord : déjà repris ou arrêté." });
    }

    // Le reçu est écrit avant la reprise : même si le driver échoue ensuite,
    // l'outil visé et la décision acceptée ne disparaissent pas de la trace.
    appendApprovalReceipt(run.id, {
      iteration: run.iterations,
      tool_id: run.pending_tool_id,
      decision,
    });

    // Reprend la boucle depuis l'état persisté.
    const decidedAt = new Date().toISOString();
    const result = await resumeAgenticLoop({
      user_id,
      conversation_id: run.conversation_id,
      driver,
      messages: run.messages,
      pending: run.pending,
      headDecision: decision,
      confirm_id: run.confirm_id,
      recorder: dbRecorder(run.id),
    });

    // Si la reprise n'a pas re-pausé, le recorder terminal a déjà nettoyé
    // l'état de pause. Ce fallback couvre un recorder DB momentanément muet.
    if (result.status !== "needs_confirm") {
      updateRun(run.id, { status: result.status, confirm_id: null, pending: null, pending_tool_id: null });
    }
    // La suite du travail (réponse finale, nouvelle demande d'accord ou arrêt) rejoint la discussion.
    if (getConversation(run.conversation_id)) recordAgenticResume(run.conversation_id, run.model, result);

    return reply.send({
      ...result,
      run_id: run.id,
      decision,
      approval_receipt: {
        run_id: run.id,
        tool_id: run.pending_tool_id,
        decision,
        status: result.status,
      },
      // Plan v3 : « Annuler » tant qu'aucun effet de ce run n'est parti depuis la décision.
      ...decisionEffectState({ run_id: run.id }, decidedAt, result.status === "needs_confirm"),
    });
  });
}
