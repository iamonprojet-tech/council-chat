// Routes workflows : ce que l'API rend après une exécution, et le refus d'un
// checkpoint qui ne correspond pas au workflow visé.

import "../test_helpers/force_test_db.ts";

import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import Fastify from "fastify";

import { registerWorkflowsRoutes } from "./routes.ts";
import { registerToolsV2Routes } from "../mcp/gateway/routes_v2.ts";
import {
  createWorkflow,
  getWorkflow,
  updateWorkflow,
  _resetForTest as resetStore,
} from "./store.ts";
import { upsertEntry } from "../mcp/gateway/tools_registry.ts";
import {
  confirmActionSha256,
  createPendingConfirm,
  getPendingConfirm,
} from "../mcp/gateway/human_confirm.ts";
import { hashSteps } from "./proposal.ts";
import { db } from "../db.ts";
import type { WorkflowStepSpec } from "./types.ts";

process.env.BOBY_GATEWAY_KEY = process.env.BOBY_GATEWAY_KEY ??
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

async function withApp<T>(fn: (app: ReturnType<typeof Fastify>) => Promise<T>): Promise<T> {
  const app = Fastify({ logger: false });
  registerWorkflowsRoutes(app);
  registerToolsV2Routes(app);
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

// S.2 — refus lié (nouveaux écrans) : `strict: true` exige la confirmation et l'empreinte vues.
describe("POST /api/workflows/:id/approve — refus strict", () => {
  const checkpoint = (wfId: string, path: string) => {
    const c = createPendingConfirm({ user_id: "bibi", tool_id: "test.routes.search", args: { path }, risk_level: "high", reason: "checkpoint de test" });
    updateWorkflow(wfId, { status: "paused", confirm_id: c.id });
    return { id: c.id, action_sha256: confirmActionSha256(getPendingConfirm(c.id)!) };
  };
  const proposal = (id: string): string => {
    seedWorkflow(id);
    const wf = getWorkflow(id)!;
    const sha = hashSteps(wf.dag.map((s) => ({ step: s.index, tool_id: s.tool_id, args: s.args, depends_on: s.depends_on })));
    updateWorkflow(id, { status: "pending_approval", payload_sha256: sha });
    return sha;
  };
  const decide = (app: ReturnType<typeof Fastify>, id: string, payload: Record<string, unknown>, user = "bibi") =>
    app.inject({ method: "POST", url: `/api/workflows/${id}/approve`, headers: { "x-boby-user": user }, payload });

  it("dossier ancien incomplet : aucune empreinte approuvable, le refus par identifiant reste possible", async () => {
    resetStore();
    const id = "wf-dossier-incomplet";
    seedWorkflow(id);
    const c = checkpoint(id, "carnet-bleu");
    db.prepare("UPDATE tools_pending_confirm SET args_json=? WHERE id=?").run("{}", c.id);
    await withApp(async (app) => {
      const list = await app.inject({ method: "GET", url: "/api/tools/pending" });
      assert.equal(list.statusCode, 200);
      assert.equal(list.json().pending.find((p: { id: string }) => p.id === c.id).action_sha256, null);
      const oldTab = await decide(app, id, { decision: "approved", strict: true, confirm_id: c.id, action_sha256: c.action_sha256 });
      assert.equal(oldTab.statusCode, 409);
      const olderClient = await decide(app, id, { decision: "approved", confirm_id: c.id });
      assert.equal(olderClient.json().ok, false);
      assert.equal(getPendingConfirm(c.id)?.status, "pending");
      assert.equal(getWorkflow(id)?.status, "paused");
      const refusal = await decide(app, id, { decision: "denied", confirm_id: c.id });
      assert.equal(refusal.statusCode, 200, refusal.body);
      assert.equal(getPendingConfirm(c.id)?.status, "denied");
      assert.equal(getWorkflow(id)?.status, "cancelled");
    });
  });

  it("une reprise après un refus durable annule avant de sélectionner un outil", async () => {
    resetStore();
    const id = "wf-reprise-refus-carnet";
    seedWorkflow(id);
    const c = checkpoint(id, "carnet-bleu");
    const { decideConfirm } = await import("../mcp/gateway/human_confirm.ts");
    assert.equal(decideConfirm(c.id, "bibi", "denied").ok, true);
    await withApp(async (app) => {
      const reprise = await app.inject({ method: "POST", url: `/api/workflows/${id}/execute` });
      assert.equal(reprise.json().workflow.status, "cancelled");
      assert.equal(getPendingConfirm(c.id)?.status, "denied");
    });
  });

  it("format historique avec signature de contexte valide : empreinte affichée et accord acceptés", async () => {
    resetStore();
    const id = "wf-dossier-historique";
    seedWorkflow(id);
    const c = checkpoint(id, "carnet-bleu");
    const pending = getPendingConfirm(c.id)!;
    const historical = { args: JSON.parse(pending.args_json), sig: pending.args_signature };
    db.prepare("UPDATE tools_pending_confirm SET args_json=?, expires_at=datetime(expires_at) WHERE id=?").run(JSON.stringify(historical), c.id);
    await withApp(async (app) => {
      const list = await app.inject({ method: "GET", url: "/api/tools/pending" });
      assert.equal(list.json().pending.find((p: { id: string }) => p.id === c.id).action_sha256, c.action_sha256);
      const decision = await decide(app, id, { decision: "approved", strict: true, confirm_id: c.id, action_sha256: c.action_sha256 });
      assert.equal(decision.statusCode, 200, decision.body);
      assert.equal(getWorkflow(id)?.status, "done");
    });
  });

  it("vieil onglet : étape A vue, remplacée par B, refus portant A → 409, B intacte", async () => {
    resetStore();
    seedWorkflow("wf-s2-stale");
    const a = checkpoint("wf-s2-stale", "a");
    const b = checkpoint("wf-s2-stale", "b");
    await withApp(async (app) => {
      const res = await decide(app, "wf-s2-stale", { decision: "denied", strict: true, confirm_id: a.id, action_sha256: a.action_sha256 });
      assert.equal(res.statusCode, 409, res.body);
      assert.equal(res.json().code, "CONFIRM_STALE");
    });
    assert.equal(getPendingConfirm(b.id)?.status, "pending");
    assert.equal(getWorkflow("wf-s2-stale")?.confirm_id, b.id);
  });

  it("vieil onglet : proposition vue, workflow arrêté depuis sur une étape jamais vue → 409, étape intacte", async () => {
    resetStore();
    const sha = proposal("wf-s2-moved");
    const b = checkpoint("wf-s2-moved", "b");
    await withApp(async (app) => {
      const res = await decide(app, "wf-s2-moved", { decision: "denied", strict: true, payload_sha256: sha });
      assert.equal(res.statusCode, 409, res.body);
      assert.equal(res.json().code, "CONFIRM_STALE");
    });
    assert.equal(getPendingConfirm(b.id)?.status, "pending");
    assert.equal(getWorkflow("wf-s2-moved")?.status, "paused");
  });

  it("refus strict sans confirmation, empreinte ou payload → 409, rien consommé", async () => {
    resetStore();
    seedWorkflow("wf-s2-missing");
    const a = checkpoint("wf-s2-missing", "a");
    proposal("wf-s2-prop");
    await withApp(async (app) => {
      for (const [id, payload, code] of [
        ["wf-s2-missing", { decision: "denied", strict: true }, "CONFIRM_STALE"],
        ["wf-s2-missing", { decision: "denied", strict: true, confirm_id: a.id }, "ACTION_CHANGED"],
        ["wf-s2-missing", { decision: "approved", strict: true, confirm_id: a.id, action_sha256: "0".repeat(64) }, "ACTION_CHANGED"],
        ["wf-s2-prop", { decision: "denied", strict: true }, "PAYLOAD_CHANGED"],
        ["wf-s2-prop", { decision: "denied", strict: "true" }, "INVALID_STRICT"],
      ] as const) {
        const res = await decide(app, id, payload);
        assert.equal(res.statusCode, code === "INVALID_STRICT" ? 400 : 409, res.body);
        assert.equal(res.json().code, code);
      }
    });
    assert.equal(getPendingConfirm(a.id)?.status, "pending");
    assert.equal(getWorkflow("wf-s2-prop")?.status, "pending_approval");
  });

  it("refus strict sur une étape expirée → 409 CONFIRM_CLOSED", async () => {
    resetStore();
    seedWorkflow("wf-s2-closed");
    const a = checkpoint("wf-s2-closed", "a");
    db.prepare("UPDATE tools_pending_confirm SET expires_at=? WHERE id=?").run("2000-01-01T00:00:00.000Z", a.id);
    await withApp(async (app) => {
      const res = await decide(app, "wf-s2-closed", { decision: "denied", strict: true, confirm_id: a.id, action_sha256: a.action_sha256 });
      assert.equal(res.statusCode, 409, res.body);
      assert.equal(res.json().code, "CONFIRM_CLOSED");
    });
    assert.equal(getWorkflow("wf-s2-closed")?.status, "paused");
  });

  it("refus strict d'un autre utilisateur → 403, rien consommé", async () => {
    resetStore();
    seedWorkflow("wf-s2-owner");
    const a = checkpoint("wf-s2-owner", "a");
    await withApp(async (app) => {
      const res = await decide(app, "wf-s2-owner", { decision: "denied", strict: true, confirm_id: a.id, action_sha256: a.action_sha256 }, "intrus");
      assert.equal(res.statusCode, 403, res.body);
    });
    assert.equal(getPendingConfirm(a.id)?.status, "pending");
  });

  it("refus strict correct → appliqué (étape et proposition)", async () => {
    resetStore();
    seedWorkflow("wf-s2-ok");
    const a = checkpoint("wf-s2-ok", "a");
    const sha = proposal("wf-s2-prop-ok");
    await withApp(async (app) => {
      const res = await decide(app, "wf-s2-ok", { decision: "denied", strict: true, confirm_id: a.id, action_sha256: a.action_sha256 });
      assert.equal(res.statusCode, 200, res.body);
      assert.equal(res.json().decision, "denied");
      const prop = await decide(app, "wf-s2-prop-ok", { decision: "denied", strict: true, payload_sha256: sha });
      assert.equal(prop.statusCode, 200, prop.body);
      assert.equal(prop.json().decision, "rejected");
    });
    assert.equal(getPendingConfirm(a.id)?.status, "denied");
    assert.equal(getWorkflow("wf-s2-prop-ok")?.status, "cancelled");
  });

  it("ancien écran : corps vide = refus, inchangé", async () => {
    resetStore();
    seedWorkflow("wf-s2-legacy");
    const a = checkpoint("wf-s2-legacy", "a");
    await withApp(async (app) => {
      const res = await decide(app, "wf-s2-legacy", {});
      assert.equal(res.statusCode, 200, res.body);
      assert.equal(res.json().decision, "denied");
    });
    assert.equal(getPendingConfirm(a.id)?.status, "denied");
  });
});
