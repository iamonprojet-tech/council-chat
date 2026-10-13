// Persistance jobs + events. Réutilise la connection SQLite globale de
// db.ts (un seul fichier `data/council.sqlite`, mode WAL).
//
// Garanties :
// - appendRunEvent() est atomique (BEGIN IMMEDIATE / COMMIT).
// - Les transitions sont validées AVANT d'écrire (state-machine.ts) ET
//   AU MOMENT d'écrire (CHECK contraint en SQL via current_state).
// - La chaîne de hash est vérifiée à l'append : si le prev_hash en mémoire
//   ne matche pas le dernier hash en base pour ce job, on refuse.
// - seq est strictement monotone par job (UNIQUE(job_id, seq)).
//
// L'idée du double verrou (mémoire + SQL) : un agent runner buggé ne peut
// pas corrompre l'historique, et une corruption directe en base (édition
// manuelle) est détectée à la prochaine vérification de la chaîne.

import { randomUUID } from "node:crypto";

import { db } from "../db.ts";
import {
  GENESIS_HASH,
  canonicalizePayload,
  computeEventHash,
} from "./hash-chain.ts";
import {
  assertTransition,
  canTransition,
  isJobState,
  isTerminalState,
  type JobState,
} from "./state-machine.ts";
import { pushTrigger } from "../push/triggers.ts";

// --- Schéma ---------------------------------------------------------------
// Conventions :
// - id : UUID v4 textuel (consistant avec le reste du repo : conversations,
//   messages, work_orders).
// - current_state : dénormalisation pour pouvoir filter / index sans
//   recalculer depuis events. Toujours == to_state du dernier event.
// - intent : payload JSON de l'intent reçu (Telegram, API, etc.).
// - job_events.seq : monotone par job, démarre à 1.
// - prev_hash : GENESIS_HASH pour seq=1, sinon hash de l'event précédent.

db.exec(`
  CREATE TABLE IF NOT EXISTS jobs (
    id              TEXT PRIMARY KEY,
    intent          TEXT NOT NULL DEFAULT '{}',
    current_state   TEXT NOT NULL,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_jobs_state ON jobs(current_state, created_at);

  CREATE TABLE IF NOT EXISTS job_events (
    id              TEXT PRIMARY KEY,
    job_id          TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    seq             INTEGER NOT NULL,
    from_state      TEXT,
    to_state        TEXT NOT NULL,
    payload         TEXT NOT NULL DEFAULT '{}',
    prev_hash       TEXT NOT NULL,
    hash            TEXT NOT NULL,
    created_at      TEXT NOT NULL,
    UNIQUE(job_id, seq)
  );

  CREATE INDEX IF NOT EXISTS idx_job_events_chain ON job_events(job_id, seq);
`);

// --- Types ----------------------------------------------------------------

export interface Job {
  id: string;
  intent: unknown;
  currentState: JobState;
  createdAt: string;
  updatedAt: string;
}

export interface JobEvent {
  id: string;
  jobId: string;
  seq: number;
  fromState: JobState | null;
  toState: JobState;
  payload: unknown;
  prevHash: string;
  hash: string;
  createdAt: string;
}

// --- Lecture --------------------------------------------------------------

/** Séquence du dernier événement ; une chaîne vide n'a pas encore de rang. */
function lastEventSeq(events: ReadonlyArray<{ seq: number }>): number {
  const last = events.at(-1);
  if (last === undefined) return 0;
  return last.seq;
}

export function getJob(id: string): Job | null {
  const row = db
    .prepare(
      "SELECT id, intent, current_state, created_at, updated_at FROM jobs WHERE id = ?",
    )
    .get(id) as
    | {
        id: string;
        intent: string;
        current_state: string;
        created_at: string;
        updated_at: string;
      }
    | undefined;
  if (!row) return null;
  return rowToJob(row);
}

export function listJobsByState(state: JobState, limit?: number, offset?: number): Job[] {
  if (limit === undefined) limit = 100;
  if (offset === undefined) offset = 0;
  // rowid SQLite est monotone par insertion → vrai FIFO même pour jobs
  // créés à la même ms. id (UUID) serait pseudo-random et casserait FIFO.
  // Fix audit Codex T#5 P2.
  const rows = db
    .prepare(
      "SELECT id, intent, current_state, created_at, updated_at FROM jobs WHERE current_state = ? ORDER BY created_at ASC, rowid ASC LIMIT ? OFFSET ?",
    )
    .all(state, limit, offset) as Array<{
    id: string;
    intent: string;
    current_state: string;
    created_at: string;
    updated_at: string;
  }>;
  return rows.map(rowToJob);
}

/**
 * Liste les N jobs les plus récents (tous états). Utilisée par /jobs Telegram
 * pour montrer l'activité récente. Évite que les callers fassent du SQL direct
 * sur la table `jobs` (fix audit Gemini P3 nuit 22-mai).
 */
export function listRecentJobs(limit = 10): Job[] {
  const rows = db
    .prepare(
      "SELECT id, intent, current_state, created_at, updated_at FROM jobs ORDER BY created_at DESC, rowid DESC LIMIT ?",
    )
    .all(limit) as Array<{
    id: string;
    intent: string;
    current_state: string;
    created_at: string;
    updated_at: string;
  }>;
  return rows.map(rowToJob);
}

export function listJobEvents(jobId: string): JobEvent[] {
  const events = loadJobEvents(jobId);
  const jobRow = db
    .prepare("SELECT current_state FROM jobs WHERE id = ?")
    .get(jobId) as { current_state: string } | undefined;
  if (!jobRow) {
    if (events.length === 0) return [];
    throw new HashChainError(jobId, 0, "events orphelins sans job");
  }
  if (!isJobState(jobRow.current_state)) {
    throw new HashChainError(
      jobId,
      0,
      `état courant invalide (${jobRow.current_state})`,
    );
  }
  const verified = verifyEventChain(jobId, events, jobRow.current_state);
  if (!verified.ok) {
    throw new HashChainError(jobId, verified.brokenAt, verified.reason);
  }
  return events;
}

function loadJobEvents(jobId: string): JobEvent[] {
  const rows = db
    .prepare(
      "SELECT id, job_id, seq, from_state, to_state, payload, prev_hash, hash, created_at FROM job_events WHERE job_id = ? ORDER BY seq ASC",
    )
    .all(jobId) as Array<{
    id: string;
    job_id: string;
    seq: number;
    from_state: string | null;
    to_state: string;
    payload: string;
    prev_hash: string;
    hash: string;
    created_at: string;
  }>;
  return rows.map(rowToEvent);
}

// --- Écriture -------------------------------------------------------------

/**
 * Crée un job dans l'état initial PENDING + son event genesis (seq=1).
 * Retourne le job hydraté et l'event créé.
 */
export function createJob(intent: unknown, idOverride?: string): {
  job: Job;
  event: JobEvent;
} {
  const id = idOverride ?? randomUUID();
  const now = isoNow();
  const seq = 1;
  const prevHash = GENESIS_HASH;
  const hash = computeEventHash({
    prevHash,
    jobId: id,
    seq,
    fromState: null,
    toState: "PENDING",
    payload: intent,
    createdAt: now,
  });
  const payloadJson = canonicalizePayload(intent);

  const tx = db.prepare("BEGIN IMMEDIATE");
  const commit = db.prepare("COMMIT");
  const rollback = db.prepare("ROLLBACK");
  tx.run();
  try {
    db.prepare(
      "INSERT INTO jobs (id, intent, current_state, created_at, updated_at) VALUES (?, ?, 'PENDING', ?, ?)",
    ).run(id, payloadJson, now, now);
    const eventId = randomUUID();
    db.prepare(
      "INSERT INTO job_events (id, job_id, seq, from_state, to_state, payload, prev_hash, hash, created_at) VALUES (?, ?, ?, NULL, 'PENDING', ?, ?, ?, ?)",
    ).run(eventId, id, seq, payloadJson, prevHash, hash, now);
    commit.run();
    return {
      job: {
        id,
        intent,
        currentState: "PENDING",
        createdAt: now,
        updatedAt: now,
      },
      event: {
        id: eventId,
        jobId: id,
        seq,
        fromState: null,
        toState: "PENDING",
        payload: intent,
        prevHash,
        hash,
        createdAt: now,
      },
    };
  } catch (err) {
    rollback.run();
    throw err;
  }
}

/**
 * Append un event de transition. Le seul moyen autorisé de changer
 * l'état d'un job.
 *
 * Étapes (toutes dans la même transaction IMMEDIATE) :
 * 1. SELECT verrouillé du job courant + dernier event (pour récupérer
 *    le prev_hash et le seq).
 * 2. assertTransition() (state-machine) — refuse si transition illégale.
 * 3. Vérifie cohérence chain : prev_hash en mémoire == hash du dernier
 *    event en base.
 * 4. Calcule le nouveau hash.
 * 5. INSERT event + UPDATE jobs.current_state (avec WHERE current_state = ?
 *    pour détecter une concurrence et rollback si quelqu'un d'autre a
 *    modifié le job entre-temps).
 *
 * Lève une erreur si :
 * - Le job n'existe pas (JobNotFoundError).
 * - La transition est illégale (IllegalTransitionError depuis state-machine).
 * - La chaîne de hash est corrompue (HashChainError).
 * - Une race a changé current_state entre SELECT et UPDATE (ConcurrencyError).
 */
export function appendRunEvent(
  jobId: string,
  toState: JobState,
  payload: unknown = {},
): JobEvent {
  const tx = db.prepare("BEGIN IMMEDIATE");
  const commit = db.prepare("COMMIT");
  const rollback = db.prepare("ROLLBACK");
  tx.run();
  try {
    const jobRow = db
      .prepare("SELECT current_state FROM jobs WHERE id = ?")
      .get(jobId) as { current_state: string } | undefined;
    if (!jobRow) {
      throw new JobNotFoundError(jobId);
    }
    if (!isJobState(jobRow.current_state)) {
      throw new Error(
        `État corrompu en base pour job ${jobId}: '${jobRow.current_state}'`,
      );
    }
    const fromState = jobRow.current_state as JobState;
    const events = loadJobEvents(jobId);
    const verified = verifyEventChain(jobId, events, fromState);
    if (!verified.ok) {
      throw new HashChainError(jobId, verified.brokenAt, verified.reason);
    }
    const lastEvent = events.at(-1);
    if (!lastEvent) {
      throw new HashChainError(jobId, 0, "event genesis absent");
    }
    assertTransition(fromState, toState);

    const seq = lastEvent.seq + 1;
    const prevHash = lastEvent.hash;
    const now = isoNow();
    const payloadJson = canonicalizePayload(payload);
    const hash = computeEventHash({
      prevHash,
      jobId,
      seq,
      fromState,
      toState,
      payload,
      createdAt: now,
    });
    const eventId = randomUUID();

    db.prepare(
      "INSERT INTO job_events (id, job_id, seq, from_state, to_state, payload, prev_hash, hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(eventId, jobId, seq, fromState, toState, payloadJson, prevHash, hash, now);

    const updateRes = db
      .prepare(
        "UPDATE jobs SET current_state = ?, updated_at = ? WHERE id = ? AND current_state = ?",
      )
      .run(toState, now, jobId, fromState);
    if (updateRes.changes !== 1) {
      throw new ConcurrencyError(jobId, fromState);
    }

    commit.run();
    // Spec 003 — après COMMIT (jamais dans la transaction) : job arrivé en état terminal.
    if (isTerminalState(toState)) {
      pushTrigger({ title: `Job ${toState.toLowerCase()}`, body: `job ${jobId}`, tag: `job-${jobId}-${toState}` });
    }
    return {
      id: eventId,
      jobId,
      seq,
      fromState,
      toState,
      payload,
      prevHash,
      hash,
      createdAt: now,
    };
  } catch (err) {
    rollback.run();
    throw err;
  }
}

/**
 * Reprend explicitement un job gelé par un nouveau cycle complet. Le retour à
 * PENDING est journalisé ; les gates suivantes utilisent une nouvelle
 * génération d'approval et ne peuvent donc pas rejouer un ancien "defer".
 */
export function resumeFrozenJob(jobId: string, actor: string): JobEvent {
  if (!/^[A-Za-z0-9:_-]{1,128}$/.test(actor)) {
    throw new Error("Acteur de reprise invalide");
  }
  const job = getJob(jobId);
  if (!job) throw new JobNotFoundError(jobId);
  if (job.currentState !== "FROZEN") {
    throw new Error(`Job ${jobId} non gelé (${job.currentState})`);
  }
  return appendRunEvent(jobId, "PENDING", {
    via: "human_resume",
    actor,
  });
}

// --- Vérification chaîne --------------------------------------------------

/**
 * Re-calcule tous les hashes de la chaîne pour un job et vérifie qu'ils
 * matchent ce qui est en base. Renvoie l'index (seq) du premier event
 * corrompu, ou null si la chaîne est intègre.
 *
 * Utilisé par l'audit/replay et les tests.
 */
export function verifyHashChain(jobId: string): ChainVerification {
  const events = loadJobEvents(jobId);
  const jobRow = db
    .prepare("SELECT current_state FROM jobs WHERE id = ?")
    .get(jobId) as { current_state: string } | undefined;
  if (!jobRow) {
    return events.length === 0
      ? { ok: false, brokenAt: 0, reason: "job absent" }
      : { ok: false, brokenAt: 0, reason: "events orphelins sans job" };
  }
  if (!isJobState(jobRow.current_state)) {
    return {
      ok: false,
      brokenAt: 0,
      reason: `état courant invalide (${jobRow.current_state})`,
    };
  }
  return verifyEventChain(jobId, events, jobRow.current_state);
}

type ChainVerification =
  | { ok: true }
  | { ok: false; brokenAt: number; reason: string };

function verifyEventChain(
  jobId: string,
  events: readonly JobEvent[],
  currentState?: JobState,
): ChainVerification {
  if (events.length === 0) {
    return { ok: false, brokenAt: 0, reason: "aucun event" };
  }
  let expectedPrev = GENESIS_HASH;
  let expectedSeq = 1;
  let previousState: JobState | null = null;
  for (const ev of events) {
    if (ev.jobId !== jobId) {
      return {
        ok: false,
        brokenAt: ev.seq,
        reason: `job_id étranger (${ev.jobId})`,
      };
    }
    if (ev.seq !== expectedSeq) {
      return {
        ok: false,
        brokenAt: ev.seq,
        reason: `seq attendu ${expectedSeq}, trouvé ${ev.seq}`,
      };
    }
    if (ev.prevHash !== expectedPrev) {
      return {
        ok: false,
        brokenAt: ev.seq,
        reason: `prev_hash incohérent (attendu ${expectedPrev}, trouvé ${ev.prevHash})`,
      };
    }
    if (expectedSeq === 1) {
      if (ev.fromState !== null || ev.toState !== "PENDING") {
        return {
          ok: false,
          brokenAt: ev.seq,
          reason: "event genesis invalide",
        };
      }
    } else if (
      ev.fromState !== previousState ||
      previousState === null ||
      !canTransition(previousState, ev.toState)
    ) {
      return {
        ok: false,
        brokenAt: ev.seq,
        reason: `continuité d'état invalide (${String(ev.fromState)} → ${ev.toState})`,
      };
    }
    const recomputed = computeEventHash({
      prevHash: ev.prevHash,
      jobId: ev.jobId,
      seq: ev.seq,
      fromState: ev.fromState,
      toState: ev.toState,
      payload: ev.payload,
      createdAt: ev.createdAt,
    });
    if (recomputed !== ev.hash) {
      return {
        ok: false,
        brokenAt: ev.seq,
        reason: `hash recalculé ne matche pas (attendu ${ev.hash}, recalculé ${recomputed})`,
      };
    }
    expectedPrev = ev.hash;
    expectedSeq += 1;
    previousState = ev.toState;
  }
  if (currentState !== undefined && previousState !== currentState) {
    return {
      ok: false,
      brokenAt: lastEventSeq(events),
      reason: `jobs.current_state=${currentState} mais dernier event=${String(previousState)}`,
    };
  }
  return { ok: true };
}

// --- Erreurs --------------------------------------------------------------

export class JobNotFoundError extends Error {
  readonly jobId: string;
  constructor(jobId: string) {
    super(`Job introuvable: ${jobId}`);
    this.name = "JobNotFoundError";
    this.jobId = jobId;
  }
}

export class ConcurrencyError extends Error {
  readonly jobId: string;
  readonly expectedFromState: JobState;
  constructor(jobId: string, expectedFromState: JobState) {
    super(
      `Concurrence détectée sur job ${jobId} (état attendu ${expectedFromState} modifié entre SELECT et UPDATE)`,
    );
    this.name = "ConcurrencyError";
    this.jobId = jobId;
    this.expectedFromState = expectedFromState;
  }
}

export class HashChainError extends Error {
  readonly jobId: string;
  readonly brokenAt: number;
  readonly reason: string;

  constructor(jobId: string, brokenAt: number, reason: string) {
    super(`Chaîne d'events corrompue pour ${jobId} à seq=${brokenAt}: ${reason}`);
    this.name = "HashChainError";
    this.jobId = jobId;
    this.brokenAt = brokenAt;
    this.reason = reason;
  }
}

// --- Helpers internes -----------------------------------------------------

function isoNow(): string {
  return new Date().toISOString();
}

function rowToJob(row: {
  id: string;
  intent: string;
  current_state: string;
  created_at: string;
  updated_at: string;
}): Job {
  if (!isJobState(row.current_state)) {
    throw new Error(
      `État corrompu en base: '${row.current_state}' pour job ${row.id}`,
    );
  }
  return {
    id: row.id,
    // safeJSONParse : si la DB est éditée à la main ou corrompue, on ne
    // veut pas que le worker crash sur un JSON.parse — on retourne un
    // marqueur explicite que le caller peut détecter. Fix audit Gemini P3.
    intent: safeJSONParse(row.intent, { __corrupt: true, raw: row.intent }),
    currentState: row.current_state,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function safeJSONParse(s: string, fallback: unknown): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return fallback;
  }
}

function rowToEvent(row: {
  id: string;
  job_id: string;
  seq: number;
  from_state: string | null;
  to_state: string;
  payload: string;
  prev_hash: string;
  hash: string;
  created_at: string;
}): JobEvent {
  const fromState = row.from_state;
  if (fromState !== null && !isJobState(fromState)) {
    throw new Error(`État corrompu en base: from_state '${fromState}'`);
  }
  if (!isJobState(row.to_state)) {
    throw new Error(`État corrompu en base: to_state '${row.to_state}'`);
  }
  return {
    id: row.id,
    jobId: row.job_id,
    seq: row.seq,
    fromState: fromState as JobState | null,
    toState: row.to_state,
    payload: safeJSONParse(row.payload, { __corrupt: true, raw: row.payload }),
    prevHash: row.prev_hash,
    hash: row.hash,
    createdAt: row.created_at,
  };
}
