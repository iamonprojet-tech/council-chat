// PR-B v0.89.0 — Routes /api/workflows/*.

import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { planGoal, WorkflowPlanningUnavailableError } from "./planner.ts";
import {
  createWorkflow,
  getWorkflow,
  listWorkflows,
  listSteps,
  updateWorkflow,
  expireOldProposals,
  rebindPausedWorkflowConfirm,
  workflowProjectIds,
} from "./store.ts";
import { execute, cancel, workflowInFlight } from "./executor.ts";
import { auditPath, appendAudit } from "./audit_log.ts";
import { readFileSync, existsSync } from "node:fs";
// Brief 2 v0.91.0 — endpoint /approve consomme le confirm_id existant via
// la même API que /api/tools/confirm (decideConfirm).
import { confirmActionSha256, verifiedConfirmActionSha256, decideConfirm, getPendingConfirm, isConfirmReissuable, reissueExpiredConfirm } from "../mcp/gateway/human_confirm.ts";
import { canonicalJson, hashSteps, type ProposedStep } from "./proposal.ts";
import { normalizeApprovalDecision } from "../approval_decision.ts";
import { syncLinkedProjectsForWorkflow } from "../projects/lifecycle.ts";
import { waitAtMost, type DoneAction, type StopReport } from "../stop_report.ts";
import type { WorkflowRow } from "./types.ts";
import { decisionEffectState } from "../effect_log.ts";

const TERMINAL_WORKFLOW_STATUSES: ReadonlySet<string> = new Set(["done", "failed", "cancelled", "expired"]);

/** Étapes réellement exécutées : terminées, ou en échec après avoir démarré. */
function doneActions(wf: WorkflowRow): DoneAction[] {
  return listSteps(wf.id)
    .filter((s) => s.status === "done" || (s.status === "failed" && s.started_at !== null))
    .map((s) => ({
      label: wf.dag.find((d) => d.index === s.step_index)?.description || s.tool_id,
      at: s.finished_at,
      ok: s.status === "done",
    }));
}

/** Plan v3 : « Annuler » tant que le workflow est ouvert et qu'aucun de ses effets n'est parti depuis l'accord. */
function workflowDecisionState(id: string, decidedAt: string, wf: WorkflowRow) {
  const open = wf.status === "planned" || wf.status === "running" || wf.status === "paused";
  return decisionEffectState({ conversation_id: `workflow:${id}` }, decidedAt, open);
}

function userIdFromReq(req: FastifyRequest): string {
  const h = req.headers["x-boby-user"];
  if (typeof h === "string" && h.length > 0) return h;
  return "bibi";
}

export interface WorkflowsRoutesDeps {
  /** Action proposée dans une discussion, approuvée puis terminée : l'appelant y fait rédiger la réponse. */
  onApprovedDone?: (workflowId: string) => void;
}

export function registerWorkflowsRoutes(app: FastifyInstance, deps: WorkflowsRoutesDeps = {}): void {
  const approvedDone = (wf: WorkflowRow | undefined): void => {
    if (wf?.status === "done" && wf.proposal_message_id) deps.onApprovedDone?.(wf.id);
  };
  // Plan + créé en DB (status=planned)
  app.post("/api/workflows/plan", async (req: FastifyRequest, reply: FastifyReply) => {
    const b = (req.body ?? {}) as { goal?: string; test_mode?: boolean };
    if (typeof b.goal !== "string" || b.goal.trim().length === 0) {
      return reply.code(400).send({ ok: false, error: "goal requis" });
    }
    const user_id = userIdFromReq(req);
    let plan: Awaited<ReturnType<typeof planGoal>>;
    try {
      plan = await planGoal({ user_id, goal: b.goal, test_mode: b.test_mode === true });
    } catch (err) {
      if (err instanceof WorkflowPlanningUnavailableError) {
        return reply.code(409).send({
          ok: false,
          error: err.message,
        });
      }
      throw err;
    }
    const wf = createWorkflow({
      id: plan.workflow_id,
      user_id,
      title: plan.title,
      goal: plan.goal,
      dag: plan.dag,
      test_mode: b.test_mode === true,
    });
    return reply.send({ ok: true, workflow: wf, used_llm: plan.used_llm });
  });

  // Exécute (synchroniquement) ; renvoie status final ou needs_human
  app.post("/api/workflows/:id/execute", async (req: FastifyRequest, reply: FastifyReply) => {
    const id = (req.params as { id?: string }).id ?? "";
    // Ownership (fix audit IDOR) : seul le propriétaire peut exécuter — /approve
    // vérifiait déjà wf.user_id, pas /execute ni /cancel (incohérence).
    const wf = getWorkflow(id);
    if (!wf) return reply.code(404).send({ ok: false, error: "workflow not found" });
    if (wf.user_id !== userIdFromReq(req)) {
      return reply.code(403).send({ ok: false, error: "workflow appartient à un autre user" });
    }
    const r = await execute(id);
    if (r.workflow) syncLinkedProjectsForWorkflow(r.workflow);
    return reply.code(r.ok ? 200 : r.needs_human ? 202 : 400).send(r);
  });

  app.post("/api/workflows/:id/cancel", async (req: FastifyRequest, reply: FastifyReply) => {
    const id = (req.params as { id?: string }).id ?? "";
    const wf = getWorkflow(id);
    if (!wf) return reply.code(404).send({ ok: false, error: "workflow not found" });
    if (wf.user_id !== userIdFromReq(req)) {
      return reply.code(403).send({ ok: false, error: "workflow appartient à un autre user" });
    }
    // Déjà arrêté mais encore en vol (202 précédent) : on peut redemander le compte rendu.
    const running = workflowInFlight(id);
    if (!running && TERMINAL_WORKFLOW_STATUSES.has(wf.status)) {
      return reply.code(409).send({ ok: false, error: "workflow déjà terminé", status: wf.status });
    }
    // Une étape déjà partie n'est pas interrompue : on attend (borné) la fin de
    // la vague en cours. Sans exécution ici (`running` périmé), l'arrêt est immédiat.
    cancel(id);
    // Une exécution qui lève est aussi terminée : le compte rendu reste dû.
    if (running) await waitAtMost(running.then(() => undefined, () => undefined));
    const after = getWorkflow(id) ?? wf;
    syncLinkedProjectsForWorkflow(after);
    const confirmed = TERMINAL_WORKFLOW_STATUSES.has(after.status) && workflowInFlight(id) === null;
    const body: StopReport = {
      ok: true, kind: "workflow", id, status: after.status, confirmed,
      done_actions: doneActions(after),
      // Mesuré seulement si sa nature est connue (même règle que billing/task_cost.ts).
      cost_usd: after.cost_kind ? after.cost_usd : null,
    };
    return reply.code(confirmed ? 200 : 202).send(body);
  });

  // Brief 2 v0.91.0 — Approve workflow paused. Consomme le confirm_id puis
  // relance execute() qui détectera que confirm est approved et reprendra
  // au step paused.
  //
  // PR-AGENCY v0.93.0 — surcharge : si workflow.status === "pending_approval"
  // (proposé par IA via parser), c'est l'approbation INITIALE. On vérifie le
  // payload_sha256 (anti-substitution) + TTL, puis on bascule en "planned"
  // et on lance execute().
  app.post(
    "/api/workflows/:id/approve",
    async (req: FastifyRequest, reply: FastifyReply) => {
      const id = (req.params as { id?: string }).id ?? "";
      const b = (req.body ?? {}) as {
        confirm_id?: string;
        decision?: "approved" | "denied" | "approve" | "reject";
        payload_sha256?: string;
        action_sha256?: unknown;
        strict?: unknown;
      };
      const user_id = userIdFromReq(req);
      // S.2 — nouveaux écrans : `strict: true` exige, pour l'accord comme pour le
      // refus, l'empreinte de la proposition ou la confirmation et l'action vues.
      // Sans lui, ancien comportement (corps vide = refus de ce qui est en attente).
      const strict = b.strict === true;

      // GC : passe à "expired" les pending_approval dont le TTL est dépassé
      // avant toute lecture de wf.
      expireOldProposals();

      const wf = getWorkflow(id);
      if (!wf) return reply.code(404).send({ ok: false, error: "workflow not found" });
      if (wf.user_id !== user_id) {
        return reply.code(403).send({ ok: false, error: "workflow appartient à un autre user" });
      }
      if (b.strict !== undefined && typeof b.strict !== "boolean") {
        return reply.code(400).send({ ok: false, code: "INVALID_STRICT", error: "strict : booléen attendu" });
      }

      // FAIL-CLOSED (fix audit) : helper partagé — n'approuve que sur "approved"/
      // "approve" explicite (avant : tout sauf "denied"/"reject" → approved).
      const decisionNorm = normalizeApprovalDecision(b.decision);

      // -- Chemin v0.93.0 : workflow proposé par IA en attente d'approbation --
      if (wf.status === "pending_approval") {
        // Hash check : recalcule depuis le DAG en DB et compare au stocké +
        // à celui fourni par le client. Trois doivent matcher.
        const proposedSteps: ProposedStep[] = wf.dag.map((s) => ({
          step: s.index,
          tool_id: s.tool_id,
          args: s.args,
          depends_on: s.depends_on,
        }));
        const currentHash = hashSteps(proposedSteps);
        if (wf.payload_sha256 && currentHash !== wf.payload_sha256) {
          appendAudit({
            ts: new Date().toISOString(),
            workflow_id: id,
            kind: "workflow.failed",
            payload: { reason: "payload tampered", expected: wf.payload_sha256, got: currentHash },
          });
          return reply.code(409).send({
            ok: false,
            error: "payload modifié depuis la proposition (tampering détecté)",
          });
        }
        if ((strict || typeof b.payload_sha256 === "string") && b.payload_sha256 !== currentHash) {
          return reply.code(409).send({
            ok: false,
            code: "PAYLOAD_CHANGED",
            error: `payload_sha256 client (${String(b.payload_sha256).slice(0, 8)}…) ne correspond pas au workflow (${currentHash.slice(0, 8)}…)`,
          });
        }

        if (decisionNorm === "denied") {
          updateWorkflow(id, {
            status: "cancelled",
            error: "rejected by user",
            finished_at: new Date().toISOString(),
          });
          appendAudit({
            ts: new Date().toISOString(),
            workflow_id: id,
            kind: "workflow.rejected",
            payload: { user_id, hash: currentHash.slice(0, 8) },
          });
          return reply.send({ ok: true, decision: "rejected", workflow: getWorkflow(id) });
        }

        // Approve : bascule en planned + execute. confirm_id par step reste
        // géré par l'executor (evaluateCheckpoint) pour les steps high-risk.
        updateWorkflow(id, { status: "planned" });
        appendAudit({
          ts: new Date().toISOString(),
          workflow_id: id,
          kind: "workflow.approved",
          payload: { user_id, hash: currentHash.slice(0, 8) },
        });
        const decidedAt = new Date().toISOString();
        const only = wf.dag.length === 1 ? wf.dag[0] : undefined;
        const bound = only !== undefined && b.payload_sha256 === currentHash;
        // Lié à l'empreinte d'une action d'une étape : la demande d'accord de l'étape sera approuvée
        // aussitôt, inutile de la notifier.
        let exec = await execute(id, { quietCheckpoint: bound });
        // Action d'une seule étape : l'accord qui vient d'être donné portait sur cet outil et ces
        // arguments exacts (empreinte vérifiée). Redemander le même accord n'apportait rien.
        // Plusieurs étapes : chaque étape sensible garde son propre accord, ses arguments
        // pouvant dépendre des résultats précédents.
        const asked = exec.needs_human && bound ? getPendingConfirm(exec.needs_human.confirm_id) : null;
        if (asked && only && asked.status === "pending" && asked.tool_id === only.tool_id
          && canonicalJson(JSON.parse(asked.args_json)) === canonicalJson(only.args)
          && decideConfirm(asked.id, user_id, "approved").ok) {
          exec = await execute(id);
        }
        if (exec.workflow) syncLinkedProjectsForWorkflow(exec.workflow);
        approvedDone(exec.workflow);
        return reply
          .code(exec.ok ? 200 : exec.needs_human ? 202 : 400)
          .send({ ok: exec.ok, workflow: exec.workflow, needs_human: exec.needs_human, error: exec.error,
            ...workflowDecisionState(id, decidedAt, exec.workflow) });
      }

      // -- Chemin v0.91.0 : workflow paused sur un step requires_confirm --
      if (!wf.confirm_id) {
        return reply.code(400).send({
          ok: false,
          error: `workflow status=${wf.status} sans confirm_id pendant — rien à approuver`,
        });
      }
      // Approuver exige le checkpoint affiché (une confirmation réémise, S.1, n'est
      // approuvée que par son propre identifiant) ; un refus sans lui reste accepté
      // hors mode strict (S.2), où il est exigé lui aussi.
      const bound = strict || decisionNorm === "approved" || typeof b.confirm_id === "string";
      if (bound && b.confirm_id !== wf.confirm_id) {
        return reply.code(409).send({
          ok: false,
          code: "CONFIRM_STALE",
          error: "confirm_id ne correspond pas au checkpoint actif de ce workflow",
        });
      }
      const shown = strict ? getPendingConfirm(wf.confirm_id) : null;
      if (strict && (!shown || shown.status !== "pending")) {
        return reply.code(409).send({
          ok: false,
          code: "CONFIRM_CLOSED",
          error: `Cette action n'attend plus de décision (${shown?.status ?? "introuvable"}) : elle a expiré ou a déjà été traitée.`,
        });
      }
      if (shown && (typeof b.action_sha256 !== "string" || b.action_sha256 !== verifiedConfirmActionSha256(shown))) {
        return reply.code(409).send({
          ok: false,
          code: "ACTION_CHANGED",
          error: "L'action a changé depuis son affichage : relisez-la avant de décider.",
        });
      }
      const confirm_id = wf.confirm_id;
      const r = decideConfirm(confirm_id, user_id, decisionNorm, strict && typeof b.action_sha256 === "string" ? b.action_sha256 : undefined);
      if (!r.ok) {
        return reply.code(400).send({ ok: false, error: r.error, final: r.final });
      }
      if (decisionNorm === "denied") {
        const stopped = cancel(id, confirm_id);
        const workflow = getWorkflow(id)!;
        if (!stopped && workflow.status !== "cancelled") {
          return reply.code(409).send({ ok: false, code: "CONFIRM_STALE", error: "Le checkpoint actif a changé.", workflow });
        }
        syncLinkedProjectsForWorkflow(workflow);
        return reply.send({ ok: true, decision: "denied", confirm_id, workflow });
      }
      const decidedAt = new Date().toISOString();
      const exec = await execute(id);
      if (exec.workflow) syncLinkedProjectsForWorkflow(exec.workflow);
      approvedDone(exec.workflow);
      return reply
        .code(exec.ok ? 200 : exec.needs_human ? 202 : 400)
        .send({ ok: exec.ok, workflow: exec.workflow, needs_human: exec.needs_human, error: exec.error,
          ...workflowDecisionState(id, decidedAt, exec.workflow) });
    },
  );

  // S.1 — réémet la confirmation expirée de l'étape en pause, à l'identique et
  // sous un nouvel identifiant. Ne relance rien : l'étape attend un accord
  // explicite (…/approve avec le nouveau confirm_id).
  app.post("/api/workflows/:id/reissue-confirm", async (req: FastifyRequest, reply: FastifyReply) => {
    const id = (req.params as { id?: string }).id ?? "";
    const b = (req.body ?? {}) as { confirm_id?: unknown };
    const user_id = userIdFromReq(req);
    const wf = getWorkflow(id);
    if (!wf) return reply.code(404).send({ ok: false, error: "workflow not found" });
    if (wf.user_id !== user_id) {
      return reply.code(403).send({ ok: false, error: "workflow appartient à un autre user" });
    }
    if (wf.status !== "paused" || !wf.confirm_id) {
      return reply.code(400).send({ ok: false, code: "WORKFLOW_NOT_PAUSED", error: `workflow status=${wf.status} sans étape à renouveler` });
    }
    const previous = wf.confirm_id;
    if (b.confirm_id !== previous) {
      return reply.code(409).send({ ok: false, code: "CONFIRM_STALE", error: "confirm_id ne correspond pas au checkpoint actif de ce workflow" });
    }
    const step = wf.dag.find((d) => d.index === wf.current_step);
    const r = reissueExpiredConfirm(previous, user_id, step?.tool_id ?? null,
      (fresh) => rebindPausedWorkflowConfirm(id, previous, fresh.id));
    if (!r.ok) return reply.code(409).send({ ok: false, code: r.code, error: r.error });
    const c = r.confirm;
    appendAudit({
      ts: new Date().toISOString(), workflow_id: id, kind: "checkpoint.request",
      payload: { step_index: wf.current_step, tool_id: c.tool_id, confirm_id: c.id, expires_at: c.expires_at, reissued_from: previous },
    });
    return reply.send({
      ok: true,
      previous_confirm_id: previous,
      workflow: getWorkflow(id),
      checkpoint: {
        confirm_id: c.id, step_index: wf.current_step, expires_at: c.expires_at, action_sha256: confirmActionSha256(c),
        pending_action: { tool_id: c.tool_id, args_json: c.args_json, server: c.server ?? null },
      },
    });
  });

  app.get("/api/workflows", async (req: FastifyRequest, reply: FastifyReply) => {
    expireOldProposals();
    const q = req.query as { limit?: string };
    const limit = q.limit ? Math.max(1, Math.min(500, Number(q.limit) || 50)) : 50;
    const now = new Date().toISOString();
    return reply.send({ ok: true, workflows: listWorkflows(userIdFromReq(req), limit).map((w) => {
      const c = w.status === "paused" && w.confirm_id ? getPendingConfirm(w.confirm_id) : null;
      return { ...w, project_ids: workflowProjectIds(w), awaiting_confirmation: !!c && c.user_id === w.user_id && c.status === "pending" && c.expires_at >= now };
    }) });
  });

  app.get("/api/workflows/:id", async (req: FastifyRequest, reply: FastifyReply) => {
    const id = (req.params as { id?: string }).id ?? "";
    const wf = getWorkflow(id);
    if (!wf) return reply.code(404).send({ ok: false, error: "not found" });
    if (wf.user_id !== userIdFromReq(req)) {
      return reply.code(403).send({ ok: false, error: "workflow appartient à un autre user" });
    }
    const steps = listSteps(id);
    // S.1 : étape en pause dont la confirmation a expiré = à renouveler (…/reissue-confirm).
    const c = wf.status === "paused" && wf.confirm_id ? getPendingConfirm(wf.confirm_id) : null;
    // Réémission vouée à l'échec (confirmation antérieure ou altérée) : pas annoncée.
    const confirm_reissue_available = isConfirmReissuable(c);
    return reply.send({ ok: true, workflow: wf, steps, confirm_reissue_available });
  });

  // Sous-ressource dédiée : `/api/workflows/:id` renvoie déjà les steps, mais
  // les appelants qui ne veulent que la progression tombaient en 404
  // (audit UI 2026-08-10, P0 #6).
  app.get("/api/workflows/:id/steps", async (req: FastifyRequest, reply: FastifyReply) => {
    const id = (req.params as { id?: string }).id ?? "";
    const wf = getWorkflow(id);
    if (!wf) return reply.code(404).send({ ok: false, error: "not found" });
    if (wf.user_id !== userIdFromReq(req)) {
      return reply.code(403).send({ ok: false, error: "workflow appartient à un autre user" });
    }
    return reply.send({ ok: true, workflow_id: id, steps: listSteps(id) });
  });

  app.get(
    "/api/workflows/:id/audit",
    async (req: FastifyRequest, reply: FastifyReply) => {
      const id = (req.params as { id?: string }).id ?? "";
      const wf = getWorkflow(id);
      if (!wf) return reply.code(404).send({ ok: false, error: "not found" });
      if (wf.user_id !== userIdFromReq(req)) {
        return reply.code(403).send({ ok: false, error: "workflow appartient à un autre user" });
      }
      const path = auditPath();
      if (!existsSync(path)) return reply.send({ ok: true, entries: [] });
      const raw = readFileSync(path, "utf8");
      const entries = raw
        .split("\n")
        .filter((l) => l.length > 0)
        .map((l) => {
          try {
            return JSON.parse(l) as { workflow_id?: string };
          } catch {
            return null;
          }
        })
        .filter((e): e is { workflow_id?: string } => e !== null && e.workflow_id === id);
      return reply.send({ ok: true, entries });
    },
  );
}
