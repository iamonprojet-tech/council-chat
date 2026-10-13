import {
  beginAuditJsonlBuffering,
  db,
  discardAuditJsonlBuffer,
  flushAuditJsonlBuffer,
  insertAuditEvent,
  verifyAuditChain,
} from "../db.ts";
import { canonicalJson, sha256Canonical, type JsonValue } from "./canonical.ts";
import { getMissionRun } from "./lease.ts";

export interface StopProof {
  event_id: string;
  method: "PROCESS_EXITED";
  mission_id: string;
  run_id: string;
  worker_instance_id: string;
  pid: number;
  worker_start_token: string;
  exit_code: number | null;
  signal: string | null;
  observed_at: string;
  detail: string;
  proof_sha256: string;
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function proofBody(proof: Omit<StopProof, "event_id" | "proof_sha256">): JsonValue {
  return {
    method: proof.method,
    mission_id: proof.mission_id,
    run_id: proof.run_id,
    worker_instance_id: proof.worker_instance_id,
    pid: proof.pid,
    worker_start_token: proof.worker_start_token,
    exit_code: proof.exit_code,
    signal: proof.signal,
    observed_at: proof.observed_at,
    detail: proof.detail,
  };
}

export function recordProcessExitStopProof(input: {
  run_id: string;
  pid: number;
  exit_code: number | null;
  signal: string | null;
  observed_at: string;
  detail: string;
}): StopProof {
  const run = getMissionRun(input.run_id);
  if (!run) throw new Error("stop proof: mission run introuvable");
  if (!Number.isSafeInteger(input.pid) || input.pid < 1) throw new Error("stop proof: pid invalide");
  if (input.pid !== run.worker_pid) throw new Error("stop proof: pid non lié au mission run");
  if (input.exit_code === null && input.signal === null) {
    throw new Error("stop proof: exit code ou signal observé requis");
  }
  if (processIsAlive(input.pid)) throw new Error("stop proof: processus encore vivant");
  const body = proofBody({
    method: "PROCESS_EXITED",
    mission_id: run.mission_id,
    run_id: run.run_id,
    worker_instance_id: run.worker_instance_id,
    pid: input.pid,
    worker_start_token: run.worker_start_token,
    exit_code: input.exit_code,
    signal: input.signal,
    observed_at: input.observed_at,
    detail: input.detail,
  });
  const proofSha256 = sha256Canonical(body);
  beginAuditJsonlBuffering();
  let event: ReturnType<typeof insertAuditEvent>;
  try {
    db.exec("BEGIN IMMEDIATE");
    const canonicalRun = getMissionRun(input.run_id);
    if (!canonicalRun || canonicalRun.worker_pid !== input.pid
        || canonicalRun.worker_start_token !== run.worker_start_token) {
      throw new Error("stop proof: liaison processus modifiée");
    }
    event = insertAuditEvent(
      "continuity.writer.process_exited",
      "continuity.supervisor",
      { ...body as Record<string, JsonValue>, proof_sha256: proofSha256 },
    );
    db.exec("COMMIT");
    flushAuditJsonlBuffer();
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch { /* transaction déjà fermée */ }
    discardAuditJsonlBuffer();
    throw error;
  }
  return {
    event_id: event.id,
    ...body as Omit<StopProof, "event_id" | "proof_sha256">,
    proof_sha256: proofSha256,
  };
}

export function resolveProcessExitStopProof(proof: StopProof): StopProof {
  const audit = verifyAuditChain();
  if (!audit.ok) throw new Error("stop proof: chaîne d'audit invalide");
  const row = db.prepare(
    `SELECT kind, actor, payload_json FROM audit_events WHERE id=?`,
  ).get(proof.event_id) as { kind: string; actor: string; payload_json: string } | undefined;
  if (!row || row.kind !== "continuity.writer.process_exited" || row.actor !== "continuity.supervisor") {
    throw new Error("stop proof: événement superviseur canonique introuvable");
  }
  const payload = JSON.parse(row.payload_json) as Record<string, JsonValue>;
  const expectedBody = proofBody(proof);
  if (payload.proof_sha256 !== proof.proof_sha256
      || sha256Canonical(expectedBody) !== proof.proof_sha256
      || canonicalJson(payload) !== canonicalJson({
        ...expectedBody as Record<string, JsonValue>,
        proof_sha256: proof.proof_sha256,
      })) {
    throw new Error("stop proof: contenu ou hash incohérent");
  }
  const run = getMissionRun(proof.run_id);
  if (!run || run.mission_id !== proof.mission_id || run.worker_instance_id !== proof.worker_instance_id
      || run.worker_pid !== proof.pid || run.worker_start_token !== proof.worker_start_token) {
    throw new Error("stop proof: identité du writer incohérente");
  }
  return proof;
}
