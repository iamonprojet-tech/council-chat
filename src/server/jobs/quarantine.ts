// État DURABLE des quarantaines et des tentatives d'avancement.
//
// Pourquoi ce module existe (validation contradictoire du 2026-08-20, NO-GO A)
// --------------------------------------------------------------------------
// La première correction publiait la dégradation dans une `Map` en RAM. Cinq
// conséquences, toutes fatales :
//
//   1. un crash entre l'écriture durable `FROZEN` et la publication du signal
//      laissait la base gelée et le boot suivant VERT ;
//   2. un redémarrage avec des quarantaines non résolues reverdissait toujours ;
//   3. une résolution humaine (`/resume`) ne reverdissait jamais sans
//      redémarrage, puisque rien n'appelait `clearDegradation` ;
//   4. `maxDeployAdvanceAttempts` n'était une borne qu'À L'INTÉRIEUR d'un
//      process : chaque redémarrage remettait le compteur à zéro ;
//   5. la gate de bascule exigeait `degraded:false` alors que cinq jobs
//      historiques DEVAIENT être gelés au premier boot — contradiction
//      arithmétique.
//
// Le remède est structurel : **il n'y a plus de publication**. La dégradation
// est DÉRIVÉE de l'état durable (`jobs.current_state='FROZEN'` + le payload du
// dernier event), donc il n'existe plus de fenêtre entre « c'est vrai » et
// « c'est publié ». Les compteurs vivent en base. Et une quarantaine ATTENDUE
// peut être acquittée durablement, ce qui rend la gate satisfiable sans mentir.
//
// `job_events` ne pouvait pas porter les compteurs : `appendRunEvent` n'écrit
// que des transitions validées, et `AWAITING_DEPLOY_APPROVAL → lui-même`
// n'existe pas dans le graphe. D'où deux tables dédiées, selon le patron déjà
// utilisé partout dans le dépôt (`CREATE TABLE IF NOT EXISTS` au chargement).

import { db } from "../db.ts";

db.exec(`
  CREATE TABLE IF NOT EXISTS job_advance_state (
    job_id      TEXT NOT NULL,
    phase       TEXT NOT NULL,
    attempts    INTEGER NOT NULL DEFAULT 0,
    next_at_ms  INTEGER NOT NULL DEFAULT 0,
    last_error  TEXT NOT NULL DEFAULT '',
    updated_at  TEXT NOT NULL,
    PRIMARY KEY (job_id, phase)
  );

  CREATE TABLE IF NOT EXISTS job_quarantine_acks (
    job_id     TEXT PRIMARY KEY,
    reason     TEXT NOT NULL,
    acked_by   TEXT NOT NULL,
    acked_at   TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    note       TEXT NOT NULL DEFAULT ''
  );
`);

/** Marqueur `via` posé par la mise en quarantaine du pipeline. */
export const QUARANTINE_VIA = "deploy_advance_quarantine";

/** Phases auto-avançables qui portent un compteur durable. */
export type AdvancePhase = "AWAITING_DEPLOY_APPROVAL" | "PATCH_READY";

const ADVANCE_PHASES: readonly AdvancePhase[] = ["AWAITING_DEPLOY_APPROVAL", "PATCH_READY"];

export interface ActiveQuarantine {
  jobId: string;
  /** Motif exact posé par le pipeline (`deploy_receipt_v2_absent`, …). */
  reason: string;
  /** Seq de l'event `FROZEN` qui porte la quarantaine. */
  seq: number;
  frozenAt: string;
}

export interface QuarantineAck {
  jobId: string;
  reason: string;
  ackedBy: string;
  ackedAt: string;
  expiresAt: string;
  note: string;
}

export interface AdvanceState {
  jobId: string;
  phase: AdvancePhase;
  attempts: number;
  nextAtMs: number;
  lastError: string;
}

function parsePayload(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "string") return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    /* payload illisible : traité comme vide, la quarantaine n'est pas reconnue */
  }
  return {};
}

/**
 * Quarantaines ACTIVES, dérivées de l'état durable : job en `FROZEN` dont le
 * DERNIER event porte `quarantine:true` et le `via` du pipeline.
 *
 * Le dernier event fait foi : un job gelé puis repris puis regelé autrement ne
 * doit pas rester compté sur un motif périmé. La requête évite volontairement
 * `listJobEvents` (qui revérifie toute la chaîne de hash) : c'est une lecture
 * d'état, appelée sur le chemin de `/api/health`.
 */
export function listActiveQuarantines(): ActiveQuarantine[] {
  const rows = db.prepare(`
    SELECT e.job_id AS job_id, e.seq AS seq, e.payload AS payload, e.created_at AS created_at
    FROM jobs j
    JOIN job_events e ON e.job_id = j.id
    WHERE j.current_state = 'FROZEN'
      AND e.seq = (SELECT MAX(inner_e.seq) FROM job_events inner_e WHERE inner_e.job_id = j.id)
    ORDER BY e.job_id ASC
  `).all() as Array<{ job_id: string; seq: number; payload: unknown; created_at: string }>;
  const active: ActiveQuarantine[] = [];
  for (const row of rows) {
    const payload = parsePayload(row.payload);
    if (payload.quarantine !== true || payload.via !== QUARANTINE_VIA) continue;
    const reason = typeof payload.reason === "string" ? payload.reason : "";
    if (reason === "") continue;
    active.push({ jobId: row.job_id, reason, seq: row.seq, frozenAt: row.created_at });
  }
  return active;
}

/** Acquittements enregistrés, triés par job. */
export function listQuarantineAcks(): QuarantineAck[] {
  const rows = db.prepare(`
    SELECT job_id, reason, acked_by, acked_at, expires_at, note
    FROM job_quarantine_acks ORDER BY job_id ASC
  `).all() as Array<{
    job_id: string; reason: string; acked_by: string;
    acked_at: string; expires_at: string; note: string;
  }>;
  return rows.map(function toAck(row): QuarantineAck {
    return {
      jobId: row.job_id,
      reason: row.reason,
      ackedBy: row.acked_by,
      ackedAt: row.acked_at,
      expiresAt: row.expires_at,
      note: row.note,
    };
  });
}

const ACTOR = /^[A-Za-z0-9:._-]{1,128}$/;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/;

/**
 * Acquitte une quarantaine ATTENDUE. L'acquittement porte le motif : il ne vaut
 * que pour ce motif précis, et il EXPIRE. Un acquittement ne peut donc pas
 * masquer indéfiniment, ni couvrir une quarantaine survenue pour une autre
 * raison que celle qui a été validée.
 */
export function ackQuarantine(input: {
  jobId: string;
  reason: string;
  ackedBy: string;
  expiresAt: string;
  note?: string;
  nowIso: string;
}): QuarantineAck {
  if (!ACTOR.test(input.jobId)) throw new Error("job_id d'acquittement invalide");
  if (!ACTOR.test(input.reason)) throw new Error("motif d'acquittement invalide");
  if (!ACTOR.test(input.ackedBy)) throw new Error("acteur d'acquittement invalide");
  if (!ISO_INSTANT.test(input.expiresAt)) throw new Error("expiration d'acquittement invalide");
  if (!ISO_INSTANT.test(input.nowIso)) throw new Error("horodatage d'acquittement invalide");
  if (input.expiresAt <= input.nowIso) throw new Error("acquittement déjà expiré");
  const note = input.note ?? "";
  db.prepare(`
    INSERT INTO job_quarantine_acks (job_id, reason, acked_by, acked_at, expires_at, note)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(job_id) DO UPDATE SET
      reason = excluded.reason, acked_by = excluded.acked_by,
      acked_at = excluded.acked_at, expires_at = excluded.expires_at, note = excluded.note
  `).run(input.jobId, input.reason, input.ackedBy, input.nowIso, input.expiresAt, note);
  return {
    jobId: input.jobId,
    reason: input.reason,
    ackedBy: input.ackedBy,
    ackedAt: input.nowIso,
    expiresAt: input.expiresAt,
    note,
  };
}

/** Retire un acquittement (le job redevient dégradant s'il est encore gelé). */
export function revokeQuarantineAck(jobId: string): boolean {
  const res = db.prepare("DELETE FROM job_quarantine_acks WHERE job_id = ?").run(jobId);
  return Number(res.changes ?? 0) === 1;
}

export interface QuarantineVerdict {
  quarantine: ActiveQuarantine;
  /** Acquittement retenu, ou null. */
  ack: QuarantineAck | null;
  /** Motif du refus d'acquittement, vide si couvert ou si aucun ack. */
  ackRejected: "" | "reason_mismatch" | "expired";
}

/**
 * Confronte quarantaines actives et acquittements. Un acquittement ne couvre
 * que s'il porte le MÊME motif et n'est pas expiré ; sinon la quarantaine reste
 * dégradante et la raison du refus est nommée.
 */
export function judgeQuarantines(nowIso: string): QuarantineVerdict[] {
  const acks = new Map<string, QuarantineAck>();
  for (const ack of listQuarantineAcks()) acks.set(ack.jobId, ack);
  return listActiveQuarantines().map(function judge(quarantine): QuarantineVerdict {
    const ack = acks.get(quarantine.jobId);
    if (!ack) return { quarantine, ack: null, ackRejected: "" };
    if (ack.reason !== quarantine.reason) {
      return { quarantine, ack: null, ackRejected: "reason_mismatch" };
    }
    if (ack.expiresAt <= nowIso) return { quarantine, ack: null, ackRejected: "expired" };
    return { quarantine, ack, ackRejected: "" };
  });
}

// --- Compteurs d'avancement, durables -------------------------------------

function isAdvancePhase(value: string): value is AdvancePhase {
  return (ADVANCE_PHASES as readonly string[]).includes(value);
}

/** État courant du compteur, ou null si le job n'a jamais échoué sur cette phase. */
export function getAdvanceState(jobId: string, phase: AdvancePhase): AdvanceState | null {
  const row = db.prepare(`
    SELECT job_id, phase, attempts, next_at_ms, last_error
    FROM job_advance_state WHERE job_id = ? AND phase = ?
  `).get(jobId, phase) as
    | { job_id: string; phase: string; attempts: number; next_at_ms: number; last_error: string }
    | undefined;
  if (!row || !isAdvancePhase(row.phase)) return null;
  return {
    jobId: row.job_id,
    phase: row.phase,
    attempts: row.attempts,
    nextAtMs: row.next_at_ms,
    lastError: row.last_error,
  };
}

/**
 * Incrémente le compteur et arme le backoff, de façon DURABLE. Le compteur
 * survit au redémarrage : c'est ce qui fait de `maxDeployAdvanceAttempts` une
 * borne inter-redémarrages et non une borne intra-process.
 */
export function bumpAdvanceFailure(input: {
  jobId: string;
  phase: AdvancePhase;
  nextAtMs: number;
  lastError: string;
  nowIso: string;
}): AdvanceState {
  const previous = getAdvanceState(input.jobId, input.phase);
  const attempts = (previous?.attempts ?? 0) + 1;
  const lastError = input.lastError.slice(0, 500);
  db.prepare(`
    INSERT INTO job_advance_state (job_id, phase, attempts, next_at_ms, last_error, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(job_id, phase) DO UPDATE SET
      attempts = excluded.attempts, next_at_ms = excluded.next_at_ms,
      last_error = excluded.last_error, updated_at = excluded.updated_at
  `).run(input.jobId, input.phase, attempts, input.nextAtMs, lastError, input.nowIso);
  return {
    jobId: input.jobId,
    phase: input.phase,
    attempts,
    nextAtMs: input.nextAtMs,
    lastError,
  };
}

/** Efface le compteur d'une phase (succès, ou sortie de l'état). */
export function clearAdvanceState(jobId: string, phase: AdvancePhase): void {
  db.prepare("DELETE FROM job_advance_state WHERE job_id = ? AND phase = ?").run(jobId, phase);
}

/** Efface tous les compteurs d'un job (reprise humaine). */
export function clearAllAdvanceState(jobId: string): void {
  db.prepare("DELETE FROM job_advance_state WHERE job_id = ?").run(jobId);
}

/** Compteurs orphelins : le job n'est plus dans la phase comptée. */
export function listAdvanceStates(): AdvanceState[] {
  const rows = db.prepare(`
    SELECT job_id, phase, attempts, next_at_ms, last_error
    FROM job_advance_state ORDER BY job_id ASC, phase ASC
  `).all() as Array<{
    job_id: string; phase: string; attempts: number; next_at_ms: number; last_error: string;
  }>;
  const states: AdvanceState[] = [];
  for (const row of rows) {
    if (!isAdvancePhase(row.phase)) continue;
    states.push({
      jobId: row.job_id,
      phase: row.phase,
      attempts: row.attempts,
      nextAtMs: row.next_at_ms,
      lastError: row.last_error,
    });
  }
  return states;
}

/**
 * Réconciliation au boot : supprime les compteurs des jobs qui ne sont plus
 * dans la phase comptée. Sans ça, un job repris puis re-gaté hériterait du
 * compteur de son cycle précédent et serait mis en quarantaine trop tôt.
 * Renvoie le nombre de compteurs supprimés.
 */
export function reconcileAdvanceStateAtBoot(): number {
  const res = db.prepare(`
    DELETE FROM job_advance_state
    WHERE NOT EXISTS (
      SELECT 1 FROM jobs j WHERE j.id = job_advance_state.job_id
        AND j.current_state = job_advance_state.phase
    )
  `).run();
  return Number(res.changes ?? 0);
}
