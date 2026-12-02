// Registre DURABLE des décisions d'approval et de leur application.
//
// LE DÉFAUT
// ---------
// Le clic Telegram faisait deux écritures dans deux transactions distinctes :
//
//   1. `decideApproval` — `UPDATE approvals SET status=… WHERE status='pending'`,
//   2. `appendRunEvent`  — la transition du job.
//
// Entre les deux, rien. Si la transition échouait, ou si le process mourait,
// l'approval était **brûlée** : `decideApproval` filtre sur `status='pending'`,
// donc le clic suivant tombait sur « Déjà décidée » et n'appliquait jamais rien.
// La décision humaine existait en base, l'effet n'existait nulle part, et plus
// aucun chemin ne pouvait le rattraper.
//
// POURQUOI PAS UNE SEULE TRANSACTION
// ----------------------------------
// `appendRunEvent` ouvre son propre `BEGIN IMMEDIATE` ; SQLite refuse une
// transaction imbriquée. Envelopper les deux écritures voudrait dire réécrire
// la primitive d'écriture la plus critique du dépôt pour un correctif de
// bordure. On prend l'autre voie : un **état durable de réconciliation**, écrit
// AVANT que l'approval soit consommée, et rattrapé au boot.
//
// LE CYCLE
// --------
//   intended → applying → applied
//                   ↘  ↗
//                   failed
//
// `applying` n'est pas cosmétique : c'est le **verrou**. La prise de tentative
// est un CAS (`UPDATE … WHERE state IN ('intended','failed')`), donc deux
// processus ne peuvent pas obtenir la même tentative — la première écriture
// gagne, la seconde ne change aucune ligne. Le prix de ce verrou est qu'un
// process mort en `applying` le laisserait fermé pour toujours : c'est
// exactement ce que le rattrapage au boot doit rouvrir, et pourquoi il est
// obligatoire (`approval_reconcile.ts`).
//
// `keyboard_cleared` est le second fait durable : une décision appliquée dont
// le clavier inline est resté vivant côté Telegram invite un nouveau clic sur
// une approval déjà consommée. Le retrait du clavier étant un appel réseau, il
// échoue ; l'échec doit donc être RATTRAPABLE, pas ignoré.
//
// `receipt_key` scelle l'identité de ce qui a été approuvé (id, kind, sujet,
// payload canonique — donc `diff_sha256`, `commit_sha`, `tree_sha` pour un reçu
// deploy). Une reprise n'est acceptée que sur le même reçu.

import { createHash } from "node:crypto";
import { db } from "../db.ts";
import type { Approval, ApprovalDecision } from "../telegram/approvals.ts";
import { canonicalizePayload } from "./hash-chain.ts";

db.exec(`
  CREATE TABLE IF NOT EXISTS approval_applications (
    approval_id      TEXT PRIMARY KEY,
    decision         TEXT NOT NULL,
    job_id           TEXT NOT NULL,
    target           TEXT NOT NULL,
    receipt_key      TEXT NOT NULL,
    state            TEXT NOT NULL,
    attempts         INTEGER NOT NULL DEFAULT 0,
    last_error       TEXT NOT NULL DEFAULT '',
    keyboard_cleared INTEGER NOT NULL DEFAULT 0,
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_approval_applications_state
    ON approval_applications(state, updated_at);

  CREATE INDEX IF NOT EXISTS idx_approval_applications_keyboard
    ON approval_applications(keyboard_cleared, updated_at);
`);

// Migration additive : une base créée par une version antérieure du candidat
// n'a pas `keyboard_cleared`. Colonne ajoutée avec sa valeur par défaut — donc
// « clavier encore vivant », qui est le postulat sûr : au pire on retente un
// retrait déjà fait, ce que Telegram accepte.
{
  const columns = db.prepare("PRAGMA table_info(approval_applications)").all() as Array<
    { name: string }
  >;
  if (!columns.some(function isKeyboard(column) { return column.name === "keyboard_cleared"; })) {
    db.exec(
      "ALTER TABLE approval_applications ADD COLUMN keyboard_cleared INTEGER NOT NULL DEFAULT 0",
    );
  }
}

export type ApplicationState = "intended" | "applying" | "applied" | "failed";

/** États depuis lesquels une tentative peut être prise par un clic. */
const CLAIMABLE: readonly ApplicationState[] = ["intended", "failed"];

/**
 * États réouvrables au boot. `applying` s'y ajoute : le seul process qui
 * pouvait le détenir est mort, sinon nous ne serions pas en train de démarrer.
 */
const CLAIMABLE_AT_BOOT: readonly ApplicationState[] = ["intended", "failed", "applying"];

export interface ApprovalApplication {
  approvalId: string;
  decision: ApprovalDecision;
  jobId: string;
  target: string;
  receiptKey: string;
  state: ApplicationState;
  attempts: number;
  lastError: string;
  /** False tant que le clavier inline est — ou peut être — encore vivant. */
  keyboardCleared: boolean;
}

export class ApplicationConflictError extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = "ApplicationConflictError";
    this.code = code;
  }
}

function nowIso(): string {
  return new Date().toISOString();
}

function isState(value: string): value is ApplicationState {
  return value === "intended" || value === "applying" || value === "applied" || value === "failed";
}

function isDecision(value: string): value is ApprovalDecision {
  return value === "approve" || value === "reject" || value === "defer";
}

/**
 * Empreinte de CE qui a été approuvé. Le payload d'une approval deploy porte
 * `diff_sha256`, `commit_sha` et `tree_sha` : deux reçus différents ne peuvent
 * donc pas produire la même clé, et « déjà appliqué » devient prouvable plutôt
 * que supposé.
 */
export function approvalReceiptKey(approval: Approval): string {
  return createHash("sha256").update(
    canonicalizePayload({
      id: approval.id,
      kind: approval.kind,
      ref_id: approval.ref_id,
      subject: approval.subject,
      payload: approval.payload,
    }),
    "utf8",
  ).digest("hex");
}

/** Les reçus antérieurs au registre restent vérifiables par leur identité complète. */
export function matchesRecordedReceipt(
  approval: Approval,
  application: ApprovalApplication | null = getApplication(approval.id),
): boolean {
  return application === null || application.receiptKey === approvalReceiptKey(approval);
}

interface Row {
  approval_id: string;
  decision: string;
  job_id: string;
  target: string;
  receipt_key: string;
  state: string;
  attempts: number;
  last_error: string;
  keyboard_cleared: number;
}

function toApplication(row: Row): ApprovalApplication | null {
  if (!isState(row.state) || !isDecision(row.decision)) return null;
  return {
    approvalId: row.approval_id,
    decision: row.decision,
    jobId: row.job_id,
    target: row.target,
    receiptKey: row.receipt_key,
    state: row.state,
    attempts: row.attempts,
    lastError: row.last_error,
    keyboardCleared: row.keyboard_cleared !== 0,
  };
}

const SELECT_COLUMNS =
  "approval_id, decision, job_id, target, receipt_key, state, attempts, last_error, keyboard_cleared";

export function getApplication(approvalId: string): ApprovalApplication | null {
  const row = db.prepare(
    `SELECT ${SELECT_COLUMNS} FROM approval_applications WHERE approval_id = ?`,
  ).get(approvalId) as Row | undefined;
  return row ? toApplication(row) : null;
}

export interface IntentInput {
  approvalId: string;
  decision: ApprovalDecision;
  jobId: string;
  target: string;
  receiptKey: string;
}

/**
 * Écrit l'INTENTION d'appliquer une décision, AVANT que l'approval soit
 * consommée. Idempotent pour une intention identique ; refuse toute intention
 * qui contredirait celle déjà enregistrée — on ne réécrit pas une décision
 * humaine passée, et on n'applique pas une décision au mauvais reçu.
 */
export function recordApplicationIntent(input: IntentInput): ApprovalApplication {
  const existing = getApplication(input.approvalId);
  if (existing) {
    if (
      existing.decision !== input.decision ||
      existing.jobId !== input.jobId ||
      existing.receiptKey !== input.receiptKey
    ) {
      throw new ApplicationConflictError(
        `approval ${input.approvalId} déjà engagée sur ${existing.decision}/${existing.jobId} ` +
          "à un autre reçu",
        "APPLICATION_CONFLICT",
      );
    }
    return existing;
  }
  const at = nowIso();
  db.prepare(`
    INSERT INTO approval_applications
      (approval_id, decision, job_id, target, receipt_key, state, attempts, last_error,
       keyboard_cleared, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'intended', 0, '', 0, ?, ?)
  `).run(
    input.approvalId, input.decision, input.jobId, input.target, input.receiptKey, at, at,
  );
  return {
    approvalId: input.approvalId,
    decision: input.decision,
    jobId: input.jobId,
    target: input.target,
    receiptKey: input.receiptKey,
    state: "intended",
    attempts: 0,
    lastError: "",
    keyboardCleared: false,
  };
}

/**
 * Prend EXCLUSIVEMENT une tentative d'application, par transition atomique vers
 * `applying`.
 *
 * L'unique `UPDATE … WHERE state IN (…)` est le point de sérialisation : SQLite
 * ordonne les écritures, donc de deux appels concurrents un seul voit
 * `changes === 1`. La version précédente incrémentait un compteur sans changer
 * d'état — deux processus obtenaient donc tous les deux « leur » tentative et
 * pouvaient appliquer la même décision deux fois.
 *
 * `includeStale` n'est vrai qu'au BOOT : rouvrir un `applying` pendant que le
 * détenteur est vivant casserait précisément l'exclusion qu'on vient d'obtenir.
 */
export function claimApplicationAttempt(
  approvalId: string,
  options: { includeStale?: boolean } = {},
): boolean {
  const states = options.includeStale === true ? CLAIMABLE_AT_BOOT : CLAIMABLE;
  const placeholders = states.map(function placeholder() { return "?"; }).join(", ");
  const result = db.prepare(`
    UPDATE approval_applications
       SET state = 'applying', attempts = attempts + 1, updated_at = ?
     WHERE approval_id = ? AND state IN (${placeholders})
  `).run(nowIso(), approvalId, ...states);
  return Number(result.changes ?? 0) === 1;
}

/** Application obtenue : la tentative est close, et plus jamais reprise. */
export function markApplicationApplied(approvalId: string): void {
  db.prepare(`
    UPDATE approval_applications SET state = 'applied', last_error = '', updated_at = ?
     WHERE approval_id = ?
  `).run(nowIso(), approvalId);
}

/** Tentative rendue : l'échec est durable, et la ligne redevient réclamable. */
export function markApplicationFailed(approvalId: string, error: string): void {
  db.prepare(`
    UPDATE approval_applications SET state = 'failed', last_error = ?, updated_at = ?
     WHERE approval_id = ? AND state != 'applied'
  `).run(error.slice(0, 500), nowIso(), approvalId);
}

/** Le clavier inline a été retiré côté Telegram, et c'est constaté. */
export function markKeyboardCleared(approvalId: string): void {
  db.prepare(`
    UPDATE approval_applications SET keyboard_cleared = 1, updated_at = ?
     WHERE approval_id = ?
  `).run(nowIso(), approvalId);
}

/** Décisions humaines enregistrées dont l'effet manque encore. */
export function listUnappliedApplications(): ApprovalApplication[] {
  const rows = db.prepare(`
    SELECT ${SELECT_COLUMNS} FROM approval_applications
     WHERE state != 'applied' ORDER BY updated_at ASC
  `).all() as unknown as Row[];
  return rows.map(toApplication).filter(function isKnown(
    application: ApprovalApplication | null,
  ): application is ApprovalApplication {
    return application !== null;
  });
}

/** Décisions appliquées dont le clavier inline peut encore être vivant. */
export function listApplicationsWithLiveKeyboard(): ApprovalApplication[] {
  const rows = db.prepare(`
    SELECT ${SELECT_COLUMNS} FROM approval_applications
     WHERE state = 'applied' AND keyboard_cleared = 0 ORDER BY updated_at ASC
  `).all() as unknown as Row[];
  return rows.map(toApplication).filter(function isKnown(
    application: ApprovalApplication | null,
  ): application is ApprovalApplication {
    return application !== null;
  });
}
