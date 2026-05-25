// PR-B v0.89.0 — Executor des workflows.
//
// Exécute les steps du DAG dans l'ordre topologique. Pour chaque step :
//   1. Vérifier que tool_id existe dans registry (sinon handleMissingTool +
//      typosquat check → mark failed avec warning).
//   2. Évaluer checkpoint (test_mode skip / requires_confirm → pause).
//   3. Substituer "input_step:N" / "text_from_step:N" par les résultats
//      des steps amont (résolution simple, suffisante pour le e2e).
//   4. Invoquer le tool via gateway. En mode mock (BOBY_WORKFLOWS_MOCK=1),
//      renvoyer un résultat synthétique sans appeler le réseau.
//   5. Stocker result + status, append audit.

import { getEntry } from "../mcp/gateway/tools_registry.ts";
import { handleMissingTool } from "./discovery.ts";
import { evaluateCheckpoint } from "./checkpoints.ts";
import { appendAudit } from "./audit_log.ts";
import {
  getWorkflow,
  listSteps,
  updateStep,
  updateWorkflow,
  type CreateWorkflowInput,
} from "./store.ts";
import type { WorkflowRow, WorkflowStepRow } from "./types.ts";

const MOCK_MODE = () => process.env.BOBY_WORKFLOWS_MOCK === "1";

export interface ExecuteResult {
  ok: boolean;
  workflow: WorkflowRow;
  needs_human?: { confirm_id: string; step_index: number; reason: string };
  error?: string;
}

function resolveArgs(
  args: Record<string, unknown>,
  prior: Record<number, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (k === "input_step" || k === "text_from_step") {
      const idx = typeof v === "number" ? v : Number(v);
      const upstream = prior[idx];
      out[k === "input_step" ? "input" : "text"] = upstream ?? "";
    } else {
      out[k] = v;
    }
  }
  return out;
}

async function invokeTool(
  tool_id: string,
  args: Record<string, unknown>,
): Promise<{ ok: boolean; data?: unknown; error?: string }> {
  if (MOCK_MODE()) {
    // Mode mock : retourne un résultat synthétique pour les tests e2e
    return {
      ok: true,
      data: {
        mock: true,
        tool_id,
        echoed_args: args,
        synthetic_result: `[MOCK] ${tool_id} executed with args keys=${Object.keys(args).join(",")}`,
      },
    };
  }
  // Production : appel direct HTTP local au serveur boby.
  // Pour la nuit on garde simple : on appellera via PR-1 callTool() en
  // import direct (pas de fetch self), mais le branchement complet pour
  // tous les server_id (media, integrations…) viendra en PR-B.1.
  const entry = getEntry(tool_id);
  if (!entry) {
    return { ok: false, error: `tool ${tool_id} not in registry` };
  }
  return {
    ok: false,
    error:
      "executor en mode mock-only pour PR-B nuit ; branchement live via callTool prévu PR-B.1",
  };
}

export async function execute(workflow_id: string): Promise<ExecuteResult> {
  let wf = getWorkflow(workflow_id);
  if (!wf) return { ok: false, workflow: null as unknown as WorkflowRow, error: "workflow not found" };
  if (wf.status === "done") {
    return { ok: true, workflow: wf };
  }
  if (wf.status === "cancelled") {
    return { ok: false, workflow: wf, error: "workflow cancelled" };
  }

  if (wf.status === "planned") {
    updateWorkflow(workflow_id, {
      status: "running",
      started_at: new Date().toISOString(),
    });
    wf = getWorkflow(workflow_id)!;
  }

  const steps = listSteps(workflow_id);
  const priorResults: Record<number, unknown> = {};
  // Pré-charge les résultats des steps déjà done
  for (const s of steps) {
    if (s.status === "done" && s.result !== null) {
      priorResults[s.step_index] = s.result;
    }
  }

  for (const s of steps) {
    if (s.status === "done" || s.status === "skipped") continue;
    if (s.status === "failed") {
      return { ok: false, workflow: getWorkflow(workflow_id)!, error: `step ${s.step_index} previously failed` };
    }

    const spec = wf.dag.find((d) => d.index === s.step_index);
    if (!spec) {
      updateStep(workflow_id, s.step_index, { status: "failed", error: "spec missing for step" });
      updateWorkflow(workflow_id, { status: "failed", error: `spec missing index=${s.step_index}` });
      return { ok: false, workflow: getWorkflow(workflow_id)!, error: "spec missing" };
    }

    // 1. Discovery : tool_id existe ?
    const entry = getEntry(s.tool_id);
    if (!entry) {
      const report = handleMissingTool(workflow_id, s.tool_id);
      const warning = report.warning
        ? `${report.warning} ; candidates: ${report.candidates.slice(0, 3).map((c) => c.id).join(", ") || "none"}`
        : `tool ${s.tool_id} absent ; candidates: ${report.candidates.slice(0, 3).map((c) => c.id).join(", ") || "none"}`;
      updateStep(workflow_id, s.step_index, {
        status: "failed",
        error: warning,
      });
      appendAudit({
        ts: new Date().toISOString(),
        workflow_id,
        kind: "step.failed",
        payload: { step_index: s.step_index, tool_id: s.tool_id, reason: "missing_tool", typosquat_blocked: report.typosquat_blocked },
      });
      updateWorkflow(workflow_id, { status: "failed", error: warning, finished_at: new Date().toISOString() });
      appendAudit({
        ts: new Date().toISOString(),
        workflow_id,
        kind: "workflow.failed",
        payload: { error: warning },
      });
      return { ok: false, workflow: getWorkflow(workflow_id)!, error: warning };
    }

    // 2. Checkpoint si requires_confirm
    const cp = evaluateCheckpoint(workflow_id, wf.user_id, spec, wf.test_mode);
    if (cp.needs_human) {
      updateStep(workflow_id, s.step_index, { status: "pending" });
      updateWorkflow(workflow_id, {
        status: "paused",
        current_step: s.step_index,
        confirm_id: cp.confirm_id,
      });
      return {
        ok: false,
        workflow: getWorkflow(workflow_id)!,
        needs_human: {
          confirm_id: cp.confirm_id!,
          step_index: s.step_index,
          reason: cp.reason,
        },
      };
    }

    // 3. Resolve args + invoke
    const args = resolveArgs(spec.args, priorResults);
    updateStep(workflow_id, s.step_index, {
      status: "running",
      started_at: new Date().toISOString(),
    });
    appendAudit({
      ts: new Date().toISOString(),
      workflow_id,
      kind: "step.start",
      payload: { step_index: s.step_index, tool_id: s.tool_id },
    });

    const result = await invokeTool(s.tool_id, args);
    if (!result.ok) {
      updateStep(workflow_id, s.step_index, {
        status: "failed",
        error: result.error ?? "unknown",
        finished_at: new Date().toISOString(),
      });
      appendAudit({
        ts: new Date().toISOString(),
        workflow_id,
        kind: "step.failed",
        payload: { step_index: s.step_index, tool_id: s.tool_id, error: result.error },
      });
      updateWorkflow(workflow_id, {
        status: "failed",
        error: result.error ?? "step failed",
        finished_at: new Date().toISOString(),
      });
      appendAudit({
        ts: new Date().toISOString(),
        workflow_id,
        kind: "workflow.failed",
        payload: { error: result.error },
      });
      return { ok: false, workflow: getWorkflow(workflow_id)!, error: result.error };
    }

    priorResults[s.step_index] = result.data;
    updateStep(workflow_id, s.step_index, {
      status: "done",
      result: result.data,
      finished_at: new Date().toISOString(),
    });
    appendAudit({
      ts: new Date().toISOString(),
      workflow_id,
      kind: "step.done",
      payload: { step_index: s.step_index, tool_id: s.tool_id },
    });
    updateWorkflow(workflow_id, { current_step: s.step_index + 1 });
  }

  updateWorkflow(workflow_id, {
    status: "done",
    finished_at: new Date().toISOString(),
  });
  appendAudit({
    ts: new Date().toISOString(),
    workflow_id,
    kind: "workflow.done",
    payload: { steps: steps.length },
  });
  return { ok: true, workflow: getWorkflow(workflow_id)! };
}

export function cancel(workflow_id: string): boolean {
  const wf = getWorkflow(workflow_id);
  if (!wf) return false;
  if (wf.status === "done" || wf.status === "cancelled" || wf.status === "failed") return false;
  updateWorkflow(workflow_id, {
    status: "cancelled",
    finished_at: new Date().toISOString(),
  });
  appendAudit({
    ts: new Date().toISOString(),
    workflow_id,
    kind: "workflow.cancelled",
    payload: {},
  });
  return true;
}

export type { CreateWorkflowInput };
