// PR-B v0.89.0 — Routes /api/workflows/*.

import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { planGoal } from "./planner.ts";
import { createWorkflow, getWorkflow, listWorkflows, listSteps } from "./store.ts";
import { execute, cancel } from "./executor.ts";
import { auditPath } from "./audit_log.ts";
import { readFileSync, existsSync } from "node:fs";

function userIdFromReq(req: FastifyRequest): string {
  const h = req.headers["x-boby-user"];
  if (typeof h === "string" && h.length > 0) return h;
  return "bibi";
}

export function registerWorkflowsRoutes(app: FastifyInstance): void {
  // Plan + créé en DB (status=planned)
  app.post("/api/workflows/plan", async (req: FastifyRequest, reply: FastifyReply) => {
    const b = (req.body ?? {}) as { goal?: string; test_mode?: boolean };
    if (typeof b.goal !== "string" || b.goal.trim().length === 0) {
      return reply.code(400).send({ ok: false, error: "goal requis" });
    }
    const user_id = userIdFromReq(req);
    const plan = await planGoal({ user_id, goal: b.goal, test_mode: b.test_mode === true });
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
    const r = await execute(id);
    return reply.code(r.ok ? 200 : r.needs_human ? 202 : 400).send(r);
  });

  app.post("/api/workflows/:id/cancel", async (req: FastifyRequest, reply: FastifyReply) => {
    const id = (req.params as { id?: string }).id ?? "";
    const ok = cancel(id);
    return reply.send({ ok });
  });

  app.get("/api/workflows", async (req: FastifyRequest, reply: FastifyReply) => {
    const q = req.query as { limit?: string };
    const limit = q.limit ? Math.max(1, Math.min(500, Number(q.limit) || 50)) : 50;
    return reply.send({ ok: true, workflows: listWorkflows(userIdFromReq(req), limit) });
  });

  app.get("/api/workflows/:id", async (req: FastifyRequest, reply: FastifyReply) => {
    const id = (req.params as { id?: string }).id ?? "";
    const wf = getWorkflow(id);
    if (!wf) return reply.code(404).send({ ok: false, error: "not found" });
    const steps = listSteps(id);
    return reply.send({ ok: true, workflow: wf, steps });
  });

  app.get(
    "/api/workflows/:id/audit",
    async (req: FastifyRequest, reply: FastifyReply) => {
      const id = (req.params as { id?: string }).id ?? "";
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
