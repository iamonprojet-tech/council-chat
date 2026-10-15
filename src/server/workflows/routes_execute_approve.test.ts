// Routes workflows : ce que l'API rend après une exécution, et le refus d'un
// checkpoint qui ne correspond pas au workflow visé.

import "../test_helpers/force_test_db.ts";

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import Fastify from "fastify";

import { registerWorkflowsRoutes } from "./routes.ts";
import {
  createWorkflow,
  getWorkflow,
  updateWorkflow,
  _resetForTest as resetStore,
} from "./store.ts";
import { upsertEntry } from "../mcp/gateway/tools_registry.ts";
import {
  createPendingConfirm,
  getPendingConfirm,
} from "../mcp/gateway/human_confirm.ts";
import type { WorkflowStepSpec } from "./types.ts";

process.env.BOBY_GATEWAY_KEY = process.env.BOBY_GATEWAY_KEY ??
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

async function withApp<T>(fn: (app: ReturnType<typeof Fastify>) => Promise<T>): Promise<T> {
  const app = Fastify({ logger: false });
  registerWorkflowsRoutes(app);
  await app.ready();
  try {
    return await fn(app);
  } finally {
    await app.close();
  }
}

function seedWorkflow(id: string, status?: "paused"): void {
  const dag: WorkflowStepSpec[] = [{
    index: 0,
    tool_id: "test.routes.search",
    args: {},
    depends_on: [],
    description: "step",
    requires_confirm: false,
  }];
  upsertEntry({
    tool_id: "test.routes.search",
    server_id: "test",
    description: "outil de test",
    install_status: "ready",
  });
  createWorkflow({
    id,
    user_id: "bibi",
    title: "routes",
    goal: "prouver les routes",
    dag,
    test_mode: true,
  });
  if (status === "paused") {
    updateWorkflow(id, { status: "paused", confirm_id: "cfm-checkpoint-actif" });
  }
}

describe("POST /api/workflows/:id/execute", () => {
  it("rend le workflow terminé et resynchronise les projets liés", async () => {
    resetStore();
    seedWorkflow("wf-exec-routes");
    await withApp(async (app) => {
      const res = await app.inject({
        method: "POST",
        url: "/api/workflows/wf-exec-routes/execute",
        headers: { "x-boby-user": "bibi" },
      });
      assert.equal(res.statusCode, 200);
      const body = res.json() as { ok: boolean; workflow: { id: string; status: string } };
      assert.equal(body.ok, true);
      // Le workflow rendu est celui relu après exécution (statut final), pas
      // l'instantané d'avant appel : c'est lui qui alimente la resynchro projet.
      assert.equal(body.workflow.id, "wf-exec-routes");
      assert.equal(body.workflow.status, "done");
      assert.equal(getWorkflow("wf-exec-routes")?.status, "done");
    });
  });
});

describe("POST /api/workflows/:id/approve", () => {
  it("refuse un confirm_id qui n'est pas le checkpoint actif du workflow", async () => {
    resetStore();
    seedWorkflow("wf-confirm-routes", "paused");
    await withApp(async (app) => {
      const res = await app.inject({
        method: "POST",
        url: "/api/workflows/wf-confirm-routes/approve",
        headers: { "x-boby-user": "bibi" },
        payload: { decision: "approved", confirm_id: "cfm-dun-autre-workflow" },
      });
      assert.equal(res.statusCode, 409);
      const body = res.json() as { ok: boolean; error: string };
      assert.equal(body.ok, false);
      assert.match(body.error, /ne correspond pas au checkpoint actif/);
      // Aucun effet de bord : le workflow reste en pause sur SON checkpoint.
      const wf = getWorkflow("wf-confirm-routes");
      assert.equal(wf?.status, "paused");
      assert.equal(wf?.confirm_id, "cfm-checkpoint-actif");
    });
  });

  it("relance l'exécution et resynchronise les projets après un checkpoint approuvé", async () => {
    resetStore();
    seedWorkflow("wf-approve-routes");
    // Checkpoint RÉEL (état + signature HMAC de la state-machine), pas un
    // identifiant fabriqué : c'est lui que la route consomme avant de relancer.
    const pending = createPendingConfirm({
      user_id: "bibi",
      tool_id: "test.routes.search",
      args: {},
      risk_level: "high",
      reason: "checkpoint de test",
    });
    updateWorkflow("wf-approve-routes", { status: "paused", confirm_id: pending.id });
    await withApp(async (app) => {
      const res = await app.inject({
        method: "POST",
        url: "/api/workflows/wf-approve-routes/approve",
        headers: { "x-boby-user": "bibi" },
        payload: { decision: "approved", confirm_id: pending.id },
      });
      assert.equal(res.statusCode, 200);
      const body = res.json() as { ok: boolean; workflow: { status: string } };
      assert.equal(body.ok, true);
      // Le workflow rendu vient de la relance (statut final), et c'est cet état
      // qui est propagé aux projets liés.
      assert.equal(body.workflow.status, "done");
      assert.equal(getWorkflow("wf-approve-routes")?.status, "done");
      // Le checkpoint a été consommé : il n'est plus rejouable.
      assert.notEqual(getPendingConfirm(pending.id)?.status, "pending");
      // Plan v3 : simulation (aucun effet parti), workflow fini → plus d'« Annuler ».
      assert.equal(res.json().effect_started_at, null);
      assert.equal(res.json().cancellable, false);
    });
  });
});
