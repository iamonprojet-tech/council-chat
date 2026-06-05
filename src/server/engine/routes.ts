// Boby builder — Routes du moteur multi-IA générique (mode 'projet').
//
//   POST /api/engine/run               → lance un engine run (gated engine.enabled,
//                                         test_mode=dry-run). Le streaming live passe
//                                         par la WebSocket (mode 'projet') ; cette
//                                         route est un déclencheur/écho non-streamé.
//   GET  /api/engine/runs?conversation_id= → liste les runs (panneau).
//   GET  /api/engine/runs/:id          → un run (status + phase courante).
//   POST /api/engine/runs/:id/approve-plan → approuve le plan council (Phase1) et
//                                         déclenche l'exécution (Phase2). [P2]
//
// Calqué sur agentic/routes.ts. Gating par le setting `engine.enabled` (défaut OFF).

import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import type { Emit } from "../protocol.ts";
import { runEngine } from "./run_engine.ts";
import { isEngineEnabled } from "./config.ts";
import { getEngineRun, listEngineRuns } from "./store.ts";
import { decidePlan } from "./plan_approval.ts";
import { createConversation, getConversation } from "../db.ts";

// Emit no-op : la route REST ne streame pas (le live passe par la WS).
const noopEmit: Emit = () => {};

// Identité de l'appelant (single-user boby : "bibi" par défaut). Même idiome que
// agentic/routes.ts — utilisé pour le user_id de la confirmation HMAC du plan.
function userIdFromReq(req: FastifyRequest): string {
  const h = req.headers["x-boby-user"];
  if (typeof h === "string" && h.length > 0) return h;
  return "bibi";
}

export function registerEngineRoutes(app: FastifyInstance): void {
  app.post("/api/engine/run", async (req: FastifyRequest, reply: FastifyReply) => {
    const b = (req.body ?? {}) as {
      goal?: string;
      conversation_id?: string;
      project_id?: string;
      test_mode?: boolean;
    };
    if (typeof b.goal !== "string" || b.goal.trim().length === 0) {
      return reply.code(400).send({ ok: false, error: "goal requis" });
    }
    const test_mode = b.test_mode === true;
    if (!isEngineEnabled() && !test_mode) {
      return reply.code(403).send({
        ok: false,
        error:
          "moteur builder désactivé (engine.enabled=false). " +
          "Passe test_mode=true pour un dry-run, ou active le flag.",
      });
    }
    // La conversation doit exister (insertMessage a une FK). Si l'appelant n'en
    // fournit pas une valide, on en crée une vraie (mode 'projet').
    const provided =
      typeof b.conversation_id === "string" && b.conversation_id.length > 0 && getConversation(b.conversation_id)
        ? b.conversation_id
        : null;
    const conversation_id =
      provided ??
      createConversation(b.goal.slice(0, 60), "projet", typeof b.project_id === "string" ? b.project_id : null).id;
    const run = await runEngine({
      goal: b.goal,
      conversationId: conversation_id,
      projectId: typeof b.project_id === "string" ? b.project_id : null,
      emit: noopEmit,
      testMode: test_mode,
    });
    return reply.send({ ok: true, run });
  });

  app.get("/api/engine/runs", async (req: FastifyRequest, reply: FastifyReply) => {
    const q = req.query as { conversation_id?: string; limit?: string };
    if (typeof q.conversation_id !== "string" || q.conversation_id.length === 0) {
      return reply.code(400).send({ ok: false, error: "conversation_id requis" });
    }
    const limit = q.limit ? Math.max(1, Math.min(500, Number(q.limit) || 50)) : 50;
    return reply.send({ ok: true, runs: listEngineRuns(q.conversation_id, limit) });
  });

  app.get("/api/engine/runs/:id", async (req: FastifyRequest, reply: FastifyReply) => {
    const id = (req.params as { id?: string }).id ?? "";
    const run = getEngineRun(id);
    if (!run) return reply.code(404).send({ ok: false, error: "engine run introuvable" });
    return reply.send({ ok: true, run });
  });

  // PR#3 — approuve/refuse le plan council (Phase 1) d'un run en pause, puis (si
  // approuvé) relance l'exécution avec le plan approuvé. Réutilise la state-
  // machine human_confirm (decideConfirm atomique). Gated engine.enabled pour
  // l'exécution. Bloquant comme POST /api/engine/run (le live passe par la WS).
  app.post(
    "/api/engine/runs/:id/approve-plan",
    async (req: FastifyRequest, reply: FastifyReply) => {
      const id = (req.params as { id?: string }).id ?? "";
      const b = (req.body ?? {}) as { decision?: "approved" | "denied" | "approve" | "reject" };
      const user_id = userIdFromReq(req);
      const run = getEngineRun(id);
      if (!run) return reply.code(404).send({ ok: false, error: "engine run introuvable" });

      // FAIL-SAFE (revue MEDIUM-1) : un gate de gouvernance refuse par défaut.
      // L'exécution n'a lieu QUE si le body dit explicitement "approved"/"approve".
      // Body vide / malformé / inconnu ⇒ "denied" (jamais d'approbation accidentelle).
      const decision: "approved" | "denied" =
        b.decision === "approved" || b.decision === "approve" ? "approved" : "denied";

      // Gate AVANT de consommer l'approbation (revue Codex MEDIUM-1) : si le moteur
      // est OFF, on refuse SANS consommer le confirm — sinon le run resterait
      // coincé en 'awaiting' avec un confirm déjà 'approved' (irrécupérable).
      // Le refus (denied) reste toujours possible, lui.
      if (decision === "approved" && !isEngineEnabled()) {
        return reply.code(403).send({
          ok: false,
          error: "moteur désactivé (engine.enabled=false) — approbation refusée.",
        });
      }

      const res = decidePlan(run, user_id, decision);
      if (!res.ok) return reply.code(400).send({ ok: false, error: res.error });

      if (decision === "denied") {
        return reply.send({ ok: true, decision, run: getEngineRun(id) });
      }

      try {
        const finalRun = await runEngine({
          goal: run.goal,
          conversationId: run.conversation_id,
          projectId: run.project_id,
          emit: noopEmit,
          resumeRunId: run.id,
          approvedPlan: res.approvedPlan ?? "",
          testMode: run.test_mode,
          userId: user_id,
        });
        return reply.send({ ok: true, decision, run: finalRun });
      } catch (e) {
        // resume impossible (run disparu entre-temps) — pas de run fantôme.
        return reply.code(409).send({ ok: false, error: e instanceof Error ? e.message : "resume impossible" });
      }
    },
  );
}
