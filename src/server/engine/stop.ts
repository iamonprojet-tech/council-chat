// Arrêt effectif d'UNE mission du moteur (POST /api/engine/runs/:id/stop).
//
// Trois cas, tranchés sur l'état relu en base :
//   - exécution en vol dans CE processus → abort de son signal (propagé à la
//     planification et à la boucle agentique), puis attente bornée du statut
//     terminal écrit par runEngine ;
//   - plan en attente d'approbation → confirmation refusée et mission `aborted`
//     dans une même transaction, conditionnée au statut lu ;
//   - statut actif sans exécution ici (orphelin) → `aborted`, erreur explicite ;
//   - mission déjà finie mais run agentique encore ouvert → seul celui-ci est arrêté ;
//   - mission sous Continuity (un writer l'a détenue) → l'arrêt passe par Continuity
//     (cf. stopUnderContinuity) : plus aucune reprise ne peut la relancer.
// Dans tous les cas, ses runs agentiques ne restent ni en vol ni reprenables.
// Le compte rendu ne contient que ce que les données prouvent.

import { db, getPatchProposal, insertAuditEvent } from "../db.ts";
import { abortRunIfStatus, getRun, listDoneActions } from "../agentic/store.ts";
import { abortActiveRun, isRunActive } from "../agentic/active_runs.ts";
import { revokeConfirm } from "../mcp/gateway/human_confirm.ts";
import { engineConvId } from "./workspace_context.ts";
import { waitAtMost, type DoneAction, type StopReport } from "../stop_report.ts";
import { abortEngineRunIfStatus, getEngineRun, type EngineRunRow, type EngineRunStatus } from "./store.ts";
import { findEngineExecution } from "./runtime.ts";
import { missionCost } from "../billing/task_cost.ts";
import { appendLeaseEvent, captureWorkerProcessIdentity, getMissionLease, getMissionRun } from "../continuity/lease.ts";
import { appendRunLifecycleTransition, getRunLifecycle } from "../continuity/run-lifecycle.ts";
import { canonicalJson } from "../continuity/canonical.ts";
import { abandonPendingRecoveryForTerminalLocked, getRecovery } from "../continuity/recovery.ts";

const TERMINAL: ReadonlySet<EngineRunStatus> = new Set(["done", "aborted", "error", "interrupted"]);
// Statuts que la reprise Continuity refuse (recovery.ts, lease.ts) : `interrupted` reste reprenable.
const CONTINUITY_TERMINAL: ReadonlySet<EngineRunStatus> = new Set(["done", "aborted", "error"]);

export type StopResponse =
  | { code: 404; body: { ok: false; error: string } }
  | { code: 409; body: { ok: false; error: string; status: EngineRunStatus } }
  | { code: 200 | 202; body: StopReport };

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
  // Runs de la conversation de la mission aussi : un auto-fix encore en cours n'a pas encore son audit.
  const children = db.prepare("SELECT id FROM agentic_runs WHERE conversation_id=?").all(engineConvId(run.id)) as { id: string }[];
  agenticRunIds.push(...children.map((c) => c.id));
  // Appels d'outils des runs agentiques liés : même définition que l'arrêt d'un run agentique.
  for (const agenticRunId of new Set(agenticRunIds)) actions.push(...listDoneActions(agenticRunId));
  const patch = run.patch_proposal_id ? getPatchProposal(run.patch_proposal_id) : null;
  if (patch) actions.push({ label: "Patch proposé (à approuver)", at: patch.created_at, ok: true });
  return actions.sort((a, b) => (a.at ?? "").localeCompare(b.at ?? ""));
}

/**
 * Runs agentiques de la mission (exécution et auto-fix, conversation `engine:<id>`) :
 * une mission arrêtée n'en laisse aucun reprenable ni en vol. Comme
 * POST /api/agentic/runs/:id/stop : celui qui tourne ici est arrêté et attendu,
 * une pause est close et son accord, même déjà donné, révoqué ; un `running`
 * sans exécution nulle part est clos, seulement si la mission n'a plus
 * d'exécution ici (sinon il peut être en train de démarrer). true = l'un
 * d'eux tourne encore.
 */
function openChildRunIds(missionId: string): string[] {
  return (db.prepare(
    "SELECT id FROM agentic_runs WHERE conversation_id=? AND status IN ('running','needs_confirm')",
  ).all(engineConvId(missionId)) as { id: string }[]).map((c) => c.id);
}

async function stopChildRuns(missionId: string): Promise<boolean> {
  let stillActive = false;
  for (const id of openChildRunIds(missionId)) {
    const inFlight = abortActiveRun(id);
    if (inFlight) await waitAtMost(inFlight);
    if (isRunActive(id)) {
      stillActive = true;
      // Sorti après le délai (réponse 202), il a pu se mettre en pause : clos à sa sortie réelle.
      void inFlight?.then(() => closeChildRun(missionId, id));
      continue;
    }
    closeChildRun(missionId, id);
  }
  return stillActive;
}

function closeChildRun(missionId: string, id: string): void {
  const child = getRun(id);
  if (child?.status === "needs_confirm") {
    if (abortRunIfStatus(id, "needs_confirm", "arrêté avec sa mission") && child.confirm_id) {
      revokeConfirm(child.confirm_id, child.user_id);
    }
  } else if (child?.status === "running" && findEngineExecution(missionId) === null) {
    abortRunIfStatus(id, "running", "arrêté avec sa mission : aucune exécution en cours trouvée");
  }
}

/** Un writer Continuity a existé pour la mission (claim commité, éventuellement par un autre processus). */
function hasContinuityRun(id: string): boolean {
  return db.prepare("SELECT 1 FROM continuity_mission_runs WHERE mission_id=? LIMIT 1").get(id) !== undefined;
}

/**
 * Plan en attente : mission `aborted` et confirmation refusée dans une même transaction.
 * Claim Continuity commité entre-temps : rien n'est touché, l'arrêt repasse par Continuity.
 */
function cancelPlan(run: EngineRunRow): string | null {
  db.exec("BEGIN IMMEDIATE");
  try {
    if (!hasContinuityRun(run.id) && abortEngineRunIfStatus(run.id, run.status, "arrêt demandé : plan non approuvé") && run.confirm_id) {
      db.prepare(
        "UPDATE tools_pending_confirm SET status='denied', decided_at=? WHERE id=? AND status='pending'",
      ).run(new Date().toISOString(), run.confirm_id);
    }
    db.exec("COMMIT");
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
  return run.confirm_id;
}

/**
 * Sous Continuity : un writer ACTIVE, CREATED (avant son bail) ou en attente du Gate (quel que soit le
 * statut moteur, déjà écrit ou non), ou un writer passé et une mission que la reprise ne refuse pas encore.
 */
function underContinuity(id: string, status: EngineRunStatus): boolean {
  if (db.prepare(
    "SELECT 1 FROM continuity_mission_runs WHERE mission_id=? AND state IN ('ACTIVE','CREATED','AWAITING_GATE')",
  ).get(id)) return true;
  return !CONTINUITY_TERMINAL.has(status)
    && db.prepare("SELECT 1 FROM continuity_mission_runs WHERE mission_id=? LIMIT 1").get(id) !== undefined;
}

type ContinuityStop = {
  stopped_runs: string[]; lease_released: boolean; quarantined_effects: number; uncertain_effects: number;
};

/**
 * Arrêt par Continuity, en une transaction (sérialisée avec claim, Gate et bail) :
 *   - mission `aborted` (plan en attente : confirmation refusée) : toute reprise
 *     Continuity refuse désormais une mission terminale ;
 *   - writer ACTIVE (ou CREATED, avant son bail) → FAILED « arrêt demandé », lecture seule, sans jeton : son
 *     fencing tombe et aucune reprise ne peut partir de lui, même si le statut
 *     moteur était réécrit ensuite ;
 *   - effet incertain (reçu PREPARED, opération intermédiaire) mis en
 *     quarantaine AVANT que la mission devienne terminale (après, Continuity
 *     n'accepte plus aucune transition) : reçu UNKNOWN, opération QUARANTINED,
 *     tête QUARANTINED, comme la reprise le fait (réconciliation humaine) ;
 *   - bail rendu (événement RELEASED), quel que soit son détenteur (writer
 *     stoppé ou déjà interrompu). Seule exception : moteur déjà terminal avec un
 *     effet incertain, que plus rien ne peut quarantiner ; le bail reste, compté.
 * Appelée AVANT de couper l'exécution d'ici : le fencing tombe tout de suite et
 * un refus ne suit jamais un arrêt déjà envoyé.
 *   - reprise en attente du Gate abandonnée comme Continuity le fait pour une
 *     mission devenue terminale (run FAILED, recovery ABANDONED, tête QUARANTINED).
 * null = finalisation Continuity engagée (moteur encore complétable), ou gagnée avant le verrou : rien n'est touché.
 */
function stopUnderContinuity(id: string): ContinuityStop | null {
  const now = new Date().toISOString();
  db.exec("BEGIN IMMEDIATE");
  try {
    const current = getEngineRun(id)!;
    const writers = (db.prepare(
      "SELECT run_id FROM continuity_mission_runs WHERE mission_id=? AND state IN ('ACTIVE','CREATED')",
    ).all(id) as { run_id: string }[]).map((r) => r.run_id);
    // FINALIZING préservé tant que le moteur peut encore être complété (sinon bloqué à jamais).
    if ((!CONTINUITY_TERMINAL.has(current.status) && writers.some((w) => getRunLifecycle(w)?.to_state === "FINALIZING"))
        || (current.status === "done" && writers.length === 0)) {
      db.exec("ROLLBACK");
      return null;
    }
    const uncertainCount = (): number => (db.prepare(
      `SELECT (SELECT COUNT(*) FROM continuity_action_receipts WHERE mission_id=? AND status='PREPARED')
            + (SELECT COUNT(*) FROM continuity_operations WHERE mission_id=?
                 AND state IN ('PREPARED','STARTED','EFFECT_OBSERVED','UNCERTAIN')) AS n`,
    ).get(id, id) as { n: number }).n;
    const quarantined = CONTINUITY_TERMINAL.has(current.status) ? 0 : uncertainCount();
    if (quarantined > 0) {
      const proof = canonicalJson({ reason: "STOP_REQUESTED", observed_at: now });
      db.prepare(
        `UPDATE continuity_operations SET state='QUARANTINED', failure_reason='arrêt demandé : effet incertain',
           reconciliation_result_json=? WHERE mission_id=? AND state IN ('PREPARED','STARTED','EFFECT_OBSERVED','UNCERTAIN')`,
      ).run(proof, id);
      db.prepare(
        `UPDATE continuity_action_receipts SET status='UNKNOWN', resolution_proof_json=?, finished_at=?
         WHERE mission_id=? AND status='PREPARED'`,
      ).run(proof, now, id);
      db.prepare(
        "UPDATE continuity_checkpoint_heads SET continuity_status='QUARANTINED', updated_at=? WHERE mission_id=?",
      ).run(now, id);
    }
    if (!CONTINUITY_TERMINAL.has(current.status)
        && abortEngineRunIfStatus(id, current.status, "arrêt demandé : mission sous Continuity")
        && current.status === "awaiting_plan_approval" && current.confirm_id) {
      db.prepare(
        "UPDATE tools_pending_confirm SET status='denied', decided_at=? WHERE id=? AND status='pending'",
      ).run(now, current.confirm_id);
    }
    const pendingRecoveries = db.prepare(
      "SELECT recovery_id, recovery_run_id FROM continuity_recoveries WHERE mission_id=? AND status='PENDING_GATE'",
    ).all(id) as { recovery_id: string; recovery_run_id: string }[];
    for (const { recovery_id } of pendingRecoveries) abandonPendingRecoveryForTerminalLocked(getRecovery(recovery_id)!, now);
    for (const runId of writers) {
      db.prepare(
        `UPDATE continuity_mission_runs
         SET state='FAILED', access_mode='READ_ONLY', fencing_token=NULL,
             finished_at=COALESCE(finished_at, ?), last_heartbeat_at=?, interruption_reason='arrêt demandé'
         WHERE run_id=? AND state IN ('ACTIVE','CREATED')`,
      ).run(now, now, runId);
      if (getRunLifecycle(runId)?.to_state === "ACTIVE_WRITE") {
        appendRunLifecycleTransition({
          mission_id: id, run_id: runId, to_state: "ACTIVE_READ_ONLY",
          evidence: { reason: "STOP_REQUESTED" }, created_at: now,
        });
      }
    }
    const uncertain = uncertainCount();
    const lease = getMissionLease(id);
    const release = lease !== null && uncertain === 0;
    if (release) {
      db.prepare(
        `UPDATE continuity_mission_leases SET lease_id=NULL, holder_run_id=NULL, expires_at_ms=NULL, renewed_at=?
         WHERE mission_id=? AND holder_run_id=? AND lease_id=? AND fencing_token=?`,
      ).run(now, id, lease.run_id, lease.lease_id, lease.fencing_token);
      appendLeaseEvent(db, lease, "RELEASED", now);
    }
    db.exec("COMMIT");
    // Runs de reprise abandonnés compris : leur processus (session, Gate) peut tourner encore.
    return { stopped_runs: [...writers, ...pendingRecoveries.map((r) => r.recovery_run_id)], lease_released: release, quarantined_effects: quarantined, uncertain_effects: uncertain };
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

/** Writer stoppé mais détenu par un autre processus encore vivant : son fencing est tombé, son CLI peut tourner encore. */
function writerAliveElsewhere(runIds: string[]): boolean {
  return runIds.some((runId) => {
    const writer = getMissionRun(runId);
    if (!writer || writer.worker_pid === process.pid) return false;
    try {
      return captureWorkerProcessIdentity(writer.worker_pid).start_token === writer.worker_start_token;
    } catch {
      return false;
    }
  });
}

/** stopUnderContinuity a refusé : finalisation engagée, ou mission finie avant le verrou. */
function continuityRefusal(id: string, run: EngineRunRow): StopResponse {
  const now = getEngineRun(id) ?? run;
  const error = now.status === "done" ? "mission terminée avant l'arrêt" : "mission en cours de finalisation Continuity";
  return { code: 409, body: { ok: false, error, status: now.status } };
}

export async function stopEngineRun(id: string): Promise<StopResponse> {
  const run = getEngineRun(id);
  if (!run) return { code: 404, body: { ok: false, error: "engine run introuvable" } };
  const execution = findEngineExecution(id);
  // Statut final écrit mais exécution encore enregistrée (nettoyage) : on la suit.
  // Mission finie mais run agentique encore ouvert (pause reprenable, outil en vol) : on l'arrête.
  // Sous Continuity, `interrupted` (coupée par l'extinction) reste reprenable : elle s'arrête aussi.
  const governed = underContinuity(id, run.status);
  const finished = TERMINAL.has(run.status) && !execution && !governed;
  if (finished && openChildRunIds(id).length === 0) {
    return { code: 409, body: { ok: false, error: "mission déjà terminée", status: run.status } };
  }
  let path: "execution" | "plan" | "orphan" | "children" | "continuity";
  let planConfirmId: string | null = null;
  let continuity: ContinuityStop | null = null;
  if (finished) {
    path = "children";
  } else if (governed) {
    path = "continuity";
    continuity = stopUnderContinuity(id);
    if (!continuity) return continuityRefusal(id, run);
    // Puis le run/CLI d'ici, sans await entre les deux : son écriture finale reste `aborted`.
    if (execution) {
      execution.controller.abort();
      await waitAtMost(execution.done);
    }
  } else if (execution) {
    path = "execution";
    execution.controller.abort();
    await waitAtMost(execution.done);
    // Arrêt arrivé pendant le nettoyage qui suit la pause d'approbation : le plan est à annuler.
    const paused = getEngineRun(id);
    if (paused?.status === "awaiting_plan_approval") planConfirmId = cancelPlan(paused);
  } else if (run.status === "awaiting_plan_approval") {
    path = "plan";
    planConfirmId = cancelPlan(run);
  } else {
    path = "orphan";
    // Même garde que cancelPlan, dans une transaction : un claim commité entre-temps l'emporte.
    db.exec("BEGIN IMMEDIATE");
    try {
      if (!hasContinuityRun(id)) abortEngineRunIfStatus(id, run.status, "arrêt demandé : aucune exécution en cours trouvée");
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  // Claim Continuity commité par un autre processus entre la lecture et l'arrêt : clos à son tour
  // (plan et orphelin l'ont laissé à Continuity). Finalisation engagée entre-temps : 409, pas 200.
  if (!continuity && path !== "children" && hasContinuityRun(id)) {
    continuity = stopUnderContinuity(id);
    if (!continuity) return continuityRefusal(id, run);
  }
  const ended = getEngineRun(id) ?? run;
  // Chemin Continuity : déjà agi (writer stoppé, bail rendu), jamais de 409 après coup.
  if (path !== "children" && !continuity && ended.status !== "aborted" && TERMINAL.has(ended.status) && openChildRunIds(id).length === 0) {
    // La mission a fini d'elle-même avant que l'arrêt ne la touche.
    return { code: 409, body: { ok: false, error: "mission terminée avant l'arrêt", status: ended.status } };
  }
  const childActive = await stopChildRuns(id);
  // Relu après l'attente des runs agentiques : le moteur a pu finir entre-temps.
  const after = getEngineRun(id) ?? ended;
  // Confirmé seulement si plus rien ne tourne ici (le nettoyage final peut traîner).
  const confirmed = TERMINAL.has(after.status) && findEngineExecution(id) === null && !childActive
    && !writerAliveElsewhere(continuity?.stopped_runs ?? []);
  insertAuditEvent("engine.stop", "engine", {
    run_id: id, previous_status: run.status, path, status: after.status, confirmed,
    ...(planConfirmId !== null ? { confirm_id: planConfirmId } : {}),
    ...(continuity ? { continuity } : {}),
  });
  return {
    code: confirmed ? 200 : 202,
    body: {
      ok: true, kind: "mission", id, status: after.status, confirmed,
      // Coût persisté de ses runs agentiques (#255), comme GET /api/engine/runs/:id ; null = non mesuré.
      done_actions: missionDoneActions(after), cost_usd: missionCost(id).cost_usd,
    },
  };
}
