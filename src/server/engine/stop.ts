// Arrêt effectif d'UNE mission du moteur (POST /api/engine/runs/:id/stop).
//
// Trois cas, tranchés sur l'état relu en base :
//   - exécution en vol dans CE processus → abort de son signal (propagé à la
//     planification et à la boucle agentique), puis attente bornée du statut
//     terminal écrit par runEngine ;
//   - plan en attente d'approbation → confirmation refusée et mission `aborted`
//     dans une même transaction, conditionnée au statut lu ;
//   - statut actif sans exécution ici (orphelin) → `aborted`, erreur explicite.
// Le compte rendu ne contient que ce que les données prouvent.

import { db, getPatchProposal, insertAuditEvent } from "../db.ts";
import { listEvents } from "../agentic/store.ts";
import { abortEngineRunIfStatus, getEngineRun, type EngineRunRow, type EngineRunStatus } from "./store.ts";
import { findEngineExecution } from "./runtime.ts";
import { runCostLedger } from "../guard/run_guard.ts";

const TERMINAL: ReadonlySet<EngineRunStatus> = new Set(["done", "aborted", "error", "interrupted"]);
const STOP_WAIT_MS = 5000;

export interface DoneAction { label: string; at: string | null; ok: boolean }

export type StopResponse =
  | { code: 404; body: { ok: false; error: string } }
  | { code: 409; body: { ok: false; error: string; status: EngineRunStatus } }
  | {
    code: 200 | 202;
    body: {
      ok: true; kind: "mission"; id: string; status: EngineRunStatus; confirmed: boolean;
      done_actions: DoneAction[]; cost_usd: number | null;
    };
  };

// Étapes du journal d'audit de la mission qui attestent une action RÉELLEMENT faite.
const AUDIT_LABELS: Record<string, (p: Record<string, unknown>) => DoneAction["label"]> = {
  "engine.start": () => "Mission démarrée",
  "engine.resume": () => "Mission reprise après approbation du plan",
  "engine.plan.approved": () => "Plan approuvé",
  "engine.verify": (p) => `Tests lancés (${String(p.command ?? "commande inconnue")})`,
  "engine.autofix": (p) => `Correction automatique, tentative ${String(p.attempt ?? "?")}`,
  "engine.review": () => "Revue croisée du patch",
};

export function missionDoneActions(run: EngineRunRow): DoneAction[] {
  const kinds = Object.keys(AUDIT_LABELS);
  const rows = db.prepare(
    `SELECT ts, kind, payload_json FROM audit_events
      WHERE kind IN (${kinds.map(() => "?").join(",")}) AND json_extract(payload_json,'$.run_id')=?
      ORDER BY rowid`,
  ).all(...kinds, run.id) as { ts: string; kind: string; payload_json: string }[];
  const actions: DoneAction[] = [];
  const agenticRunIds = run.agentic_run_id ? [run.agentic_run_id] : [];
  for (const row of rows) {
    const p = JSON.parse(row.payload_json) as Record<string, unknown>;
    let ok = true;
    if (row.kind === "engine.verify") ok = p.ok === true;
    if (row.kind === "engine.autofix") {
      ok = p.fix_status === "done";
      if (typeof p.agentic_run_id === "string") agenticRunIds.push(p.agentic_run_id);
    }
    actions.push({ label: AUDIT_LABELS[row.kind]!(p), at: row.ts, ok });
  }
  // Appels d'outils des runs agentiques liés, sans les refus de sécurité.
  for (const agenticRunId of agenticRunIds) {
    for (const e of listEvents(agenticRunId)) {
      if (e.blocked_by_safety) continue;
      actions.push({ label: `Outil : ${e.tool_id ?? e.fn_name}`, at: e.created_at, ok: e.ok });
    }
  }
  const patch = run.patch_proposal_id ? getPatchProposal(run.patch_proposal_id) : null;
  if (patch) actions.push({ label: "Patch proposé (à approuver)", at: patch.created_at, ok: true });
  return actions.sort((a, b) => (a.at ?? "").localeCompare(b.at ?? ""));
}

export async function stopEngineRun(id: string, waitMs = STOP_WAIT_MS): Promise<StopResponse> {
  const run = getEngineRun(id);
  if (!run) return { code: 404, body: { ok: false, error: "engine run introuvable" } };
  if (TERMINAL.has(run.status)) {
    return { code: 409, body: { ok: false, error: "mission déjà terminée", status: run.status } };
  }
  // Continuity : une mission avec un run gouverné actif se termine par sa reprise
  // canonique (run writer, lease) ; la terminaliser ici bloquerait cet état.
  if (db.prepare("SELECT 1 FROM continuity_mission_runs WHERE mission_id=? AND state='ACTIVE'").get(id)) {
    return {
      code: 409,
      body: { ok: false, error: "mission sous Continuity : arrêt non pris en charge par cette route", status: run.status },
    };
  }
  const execution = findEngineExecution(id);
  let path: "execution" | "plan" | "orphan";
  let costUsd: number | null = null;
  if (execution) {
    path = "execution";
    execution.controller.abort();
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      execution.done,
      new Promise<void>((r) => { timer = setTimeout(r, waitMs); }),
    ]);
    clearTimeout(timer);
    // Relevé avant la sortie du registre de coût si la mission est finie, sinon en direct.
    costUsd = execution.finalCostUsd ?? runCostLedger.missionSpendUsd(id);
  } else if (run.status === "awaiting_plan_approval") {
    path = "plan";
    db.exec("BEGIN IMMEDIATE");
    try {
      if (abortEngineRunIfStatus(id, run.status, "arrêt demandé : plan non approuvé") && run.confirm_id) {
        db.prepare(
          "UPDATE tools_pending_confirm SET status='denied', decided_at=? WHERE id=? AND status='pending'",
        ).run(new Date().toISOString(), run.confirm_id);
      }
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  } else {
    path = "orphan";
    abortEngineRunIfStatus(id, run.status, "arrêt demandé : aucune exécution en cours trouvée");
  }
  const after = getEngineRun(id) ?? run;
  if (after.status !== "aborted" && TERMINAL.has(after.status)) {
    // La mission a fini d'elle-même avant que l'arrêt ne la touche.
    return { code: 409, body: { ok: false, error: "mission terminée avant l'arrêt", status: after.status } };
  }
  const confirmed = after.status === "aborted";
  insertAuditEvent("engine.stop", "engine", {
    run_id: id, previous_status: run.status, path, status: after.status, confirmed,
    ...(path === "plan" ? { confirm_id: run.confirm_id } : {}),
  });
  return {
    code: confirmed ? 200 : 202,
    body: {
      ok: true, kind: "mission", id, status: after.status, confirmed,
      done_actions: missionDoneActions(after), cost_usd: costUsd,
    },
  };
}
