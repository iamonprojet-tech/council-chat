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
import { createConversation, getConversation } from "../db.ts";

// Emit no-op : la route REST ne streame pas (le live passe par la WS).
const noopEmit: Emit = () => {};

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

  app.post(
    "/api/engine/runs/:id/approve-plan",
    async (req: FastifyRequest, reply: FastifyReply) => {
      const id = (req.params as { id?: string }).id ?? "";
      const run = getEngineRun(id);
      if (!run) return reply.code(404).send({ ok: false, error: "engine run introuvable" });
      // P2 — déclenchera la Phase 2 (exécution) après approbation du plan council.
      return reply.code(501).send({
        ok: false,
        error: "approbation de plan : disponible en P2 (Phase plan council).",
      });
    },
  );
}
