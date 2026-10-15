// Persistance des approvals Telegram (subset minimal pour S1).
//
// Une approval = demande humaine déclenchée par boby pour valider une étape.
// Elle est créée par n'importe quelle partie du système (orchestrateur,
// executor, sandbox), envoyée à l'utilisateur via Telegram, puis attend
// une décision (approve/reject/defer) cliquée sur un bouton inline.
//
// État : pending → approved | rejected | deferred | expired
//        pending → answered (kind "question", spec 006 : réponse libre dans payload.answer)
// Transition atomique (UPDATE conditionné par status='pending').
//
// Note : cette table est intentionnellement séparée de `work_orders` parce
// qu'elle peut référencer plusieurs types d'objets (work_order, deploy,
// classroom-test, etc.) — c'est le canal d'approval générique de boby v3
// (cf. spec architecture S2 : Telegram bot approval gates).

import { randomBytes } from "node:crypto";
import { db, insertAuditEvent } from "../db.ts";
import { pushTrigger } from "../push/triggers.ts";
import { emitLive } from "../live.ts";

/** Temps réel : une approval en attente apparaît dans « À valider », ou en sort. */
const toValidateChanged = (): void => emitLive({ type: "to_validate.changed" });

export type ApprovalStatus =
  | "pending"
  | "approved"
  | "rejected"
  | "deferred"
  | "answered"
  | "expired";

export type ApprovalDecision = "approve" | "reject" | "defer";

export interface Approval {
  id: string;
  /** Type d'objet attaché : "work_order", "deploy", "classroom", etc. */
  kind: string;
  /** ID externe lié (work_order_id, etc.) — peut être null si standalone. */
  ref_id: string | null;
  /** Résumé court affiché à l'humain dans Telegram (1 ligne). */
  subject: string;
  /** Payload JSON additionnel pour rejouer le contexte (diff hash, etc). */
  payload: Record<string, unknown>;
  status: ApprovalStatus;
  /** chat_id Telegram du message envoyé (pour edit ultérieur). */
  tg_chat_id: number | null;
  /** message_id Telegram (pour edit reply_markup ultérieur). */
  tg_message_id: number | null;
  /** Qui a décidé (ex: "telegram:12345" ou "system" pour expiration). */
  decided_by: string | null;
  created_at: string;
  decided_at: string | null;
}

db.exec(`
  CREATE TABLE IF NOT EXISTS approvals (
    id              TEXT PRIMARY KEY,
    kind            TEXT NOT NULL,
    ref_id          TEXT,
    subject         TEXT NOT NULL,
    payload_json    TEXT NOT NULL DEFAULT '{}',
    status          TEXT NOT NULL DEFAULT 'pending',
    tg_chat_id      INTEGER,
    tg_message_id   INTEGER,
    decided_by      TEXT,
    created_at      TEXT NOT NULL,
    decided_at      TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_approvals_status ON approvals(status, created_at);
  CREATE INDEX IF NOT EXISTS idx_approvals_ref ON approvals(kind, ref_id);
`);

const now = (): string => new Date().toISOString();

function safeParse(s: string): Record<string, unknown> {
  try {
    return JSON.parse(s) as Record<string, unknown>;
  } catch {
    return {};
  }
}

interface RawApproval extends Omit<Approval, "payload"> {
  payload_json: string;
}

function fromRow(r: RawApproval): Approval {
  return {
    id: r.id,
    kind: r.kind,
    ref_id: r.ref_id,
    subject: r.subject,
    payload: safeParse(r.payload_json),
    status: r.status,
    tg_chat_id: r.tg_chat_id,
    tg_message_id: r.tg_message_id,
    decided_by: r.decided_by,
    created_at: r.created_at,
    decided_at: r.decided_at,
  };
}

export interface CreateApprovalInput {
  /** ID déterministe optionnel pour les gates durables/rejouables. */
  id?: string;
  kind: string;
  ref_id?: string | null;
  subject: string;
  payload?: Record<string, unknown>;
  /** Spec 006 — titre et tag push quand la ligne n'est pas une approbation (question). */
  push?: { title: string; tag: string };
}

export function createApproval(input: CreateApprovalInput): Approval {
  if (input.id !== undefined && !/^[A-Za-z0-9_-]{8,64}$/.test(input.id)) {
    throw new Error("approval id déterministe invalide");
  }
  const row: Approval = {
    id: input.id ?? shortId(),
    kind: input.kind,
    ref_id: input.ref_id ?? null,
    subject: input.subject,
    payload: input.payload ?? {},
    status: "pending",
    tg_chat_id: null,
    tg_message_id: null,
    decided_by: null,
    created_at: now(),
    decided_at: null,
  };
  db.prepare(
    `INSERT INTO approvals
       (id, kind, ref_id, subject, payload_json, status,
        tg_chat_id, tg_message_id, decided_by, created_at, decided_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    row.id, row.kind, row.ref_id, row.subject, JSON.stringify(row.payload),
    row.status, row.tg_chat_id, row.tg_message_id, row.decided_by,
    row.created_at, row.decided_at,
  );
  insertAuditEvent("approval.created", "system", {
    approval_id: row.id,
    kind: row.kind,
    ref_id: row.ref_id,
  });
  // Spec 003 — le téléphone vibre quand boby attend une décision.
  const push = input.push ?? { title: "Approbation en attente", tag: `approval-${row.id}` };
  pushTrigger({ title: push.title, body: row.subject, tag: push.tag });
  toValidateChanged();
  return row;
}

/**
 * Crée une approval à ID déterministe, ou rend l'existante si son reçu est
 * strictement identique. Cette primitive permet de reprendre après un crash
 * entre la transition durable du job et l'envoi Telegram sans créer deux
 * décisions concurrentes.
 */
export function ensureApproval(input: CreateApprovalInput & { id: string }): Approval {
  const existing = getApproval(input.id);
  if (existing) {
    const expectedPayload = JSON.stringify(input.payload ?? {});
    if (existing.kind !== input.kind || existing.ref_id !== (input.ref_id ?? null) ||
        existing.subject !== input.subject || JSON.stringify(existing.payload) !== expectedPayload) {
      throw new Error(`approval déterministe ${input.id} liée à un autre reçu`);
    }
    return existing;
  }
  try {
    return createApproval(input);
  } catch (error) {
    // Une autre boucle/processus a pu insérer le même ID entre SELECT et
    // INSERT. On ne l'accepte que si son contenu est exactement le même.
    const raced = getApproval(input.id);
    if (!raced) throw error;
    const expectedPayload = JSON.stringify(input.payload ?? {});
    if (raced.kind !== input.kind || raced.ref_id !== (input.ref_id ?? null) ||
        raced.subject !== input.subject || JSON.stringify(raced.payload) !== expectedPayload) {
      throw new Error(`approval déterministe ${input.id} en conflit`);
    }
    return raced;
  }
}

export function getApproval(id: string): Approval | null {
  const r = db
    .prepare("SELECT * FROM approvals WHERE id = ?")
    .get(id) as RawApproval | undefined;
  return r ? fromRow(r) : null;
}

export interface ListApprovalsOpts {
  status?: ApprovalStatus;
  limit?: number;
  /**
   * Spec 006 — kind écarté AVANT la limite (les questions ne sont pas des
   * décisions approve/reject) : filtrer après `LIMIT` masquerait une vraie
   * décision derrière des questions plus récentes.
   */
  excludeKind?: string;
}

export function listRecentApprovals(opts: ListApprovalsOpts = {}): Approval[] {
  const limit = Math.max(1, Math.min(opts.limit ?? 20, 200));
  const where: string[] = [];
  const params: Array<string | number> = [];
  if (opts.status) {
    where.push("status = ?");
    params.push(opts.status);
  }
  if (opts.excludeKind) {
    where.push("kind <> ?");
    params.push(opts.excludeKind);
  }
  const rows = db
    .prepare(
      `SELECT * FROM approvals${where.length > 0 ? ` WHERE ${where.join(" AND ")}` : ""} ` +
        "ORDER BY created_at DESC LIMIT ?",
    )
    .all(...params, limit);
  return (rows as unknown as RawApproval[]).map(fromRow);
}

/**
 * Décide d'une approval, atomique. Renvoie `true` si la transition a eu
 * lieu (= la décision a été enregistrée). Renvoie `false` si l'approval
 * n'est pas en `pending` (conflit / déjà décidée).
 */
export function decideApproval(
  id: string,
  decision: ApprovalDecision,
  ctx: { actor: string } = { actor: "telegram:unknown" },
): boolean {
  const status: ApprovalStatus =
    decision === "approve" ? "approved"
    : decision === "reject" ? "rejected"
    : "deferred";
  const r = db
    .prepare(
      "UPDATE approvals SET status = ?, decided_by = ?, decided_at = ? " +
        "WHERE id = ? AND status = 'pending'",
    )
    .run(status, ctx.actor, now(), id);
  const ok = (r.changes ?? 0) === 1;
  if (ok) {
    insertAuditEvent("approval.decided", ctx.actor, {
      approval_id: id,
      decision,
    });
    toValidateChanged();
  }
  return ok;
}

/**
 * Spec 006 — répond à une approval de kind "question", atomique : la réponse
 * est écrite dans `payload.answer` et la ligne passe `pending → answered` en un
 * seul UPDATE. Renvoie `false` si la question n'est plus `pending` (déjà
 * répondue, expirée) : un double clic ne réécrit jamais une réponse.
 */
export function answerApproval(
  id: string,
  answer: string,
  ctx: { actor: string },
): boolean {
  const r = db
    .prepare(
      "UPDATE approvals SET status = 'answered', decided_by = ?, decided_at = ?, " +
        "payload_json = json_set(payload_json, '$.answer', ?) " +
        "WHERE id = ? AND status = 'pending'",
    )
    .run(ctx.actor, now(), answer, id);
  if ((r.changes ?? 0) !== 1) return false;
  toValidateChanged();
  return true;
}

/**
 * Enregistre que la demande d'approval a été envoyée sur Telegram.
 * Garde le mapping `approval_id -> (chat_id, message_id)` pour les futures
 * éditions (timeout, status update).
 */
export function attachTelegramMessage(
  id: string,
  chatId: number,
  messageId: number,
): boolean {
  const r = db
    .prepare(
      "UPDATE approvals SET tg_chat_id = ?, tg_message_id = ? " +
        "WHERE id = ? AND tg_chat_id IS NULL",
    )
    .run(chatId, messageId, id);
  return (r.changes ?? 0) === 1;
}

/**
 * S.6 — `/approvals` renvoie le clavier d'une approval en attente dans le chat
 * de l'expéditeur autorisé qui le demande : ce message devient la seule origine
 * acceptée pour ses boutons (les anciens sont refusés).
 */
export function moveTelegramOrigin(id: string, chatId: number, messageId: number): boolean {
  const r = db
    .prepare("UPDATE approvals SET tg_chat_id = ?, tg_message_id = ? WHERE id = ? AND status = 'pending'")
    .run(chatId, messageId, id);
  return (r.changes ?? 0) === 1;
}

/**
 * Marque les approvals trop anciennes comme `expired`. Retourne le nombre
 * d'approvals expirées. Utilisé par un tick périodique (S2+).
 */
export function expireOldApprovals(maxAgeMs: number): number {
  const threshold = new Date(Date.now() - maxAgeMs).toISOString();
  const r = db
    .prepare(
      "UPDATE approvals SET status = 'expired', decided_by = 'system', decided_at = ? " +
        "WHERE status = 'pending' AND created_at < ?",
    )
    .run(now(), threshold);
  const n = Number(r.changes ?? 0);
  if (n > 0) toValidateChanged();
  return n;
}

/**
 * Spec 006 — expire les approvals `pending` d'un kind donné plus vieilles que
 * `maxAgeMs` (horloge injectable). Renvoie les identifiants expirés, pour que
 * l'appelant journalise chaque question close.
 */
export function expireOldApprovalsOfKind(kind: string, maxAgeMs: number, nowMs: number = Date.now()): string[] {
  const threshold = new Date(nowMs - maxAgeMs).toISOString();
  const rows = db
    .prepare(
      "UPDATE approvals SET status = 'expired', decided_by = 'system', decided_at = ? " +
        "WHERE kind = ? AND status = 'pending' AND created_at < ? RETURNING id",
    )
    .all(new Date(nowMs).toISOString(), kind, threshold) as Array<{ id: string }>;
  if (rows.length > 0) toValidateChanged();
  return rows.map((r) => r.id);
}

/**
 * Toutes les approvals rattachées à un job, du plus récent au plus ancien.
 *
 * L'index `idx_approvals_ref(kind, ref_id)` existait déjà mais aucune requête
 * ne l'utilisait : il n'y avait aucune primitive « les approvals du job X »,
 * donc aucun moyen de nettoyer derrière un job gelé.
 */
export function listApprovalsForRef(refId: string): Approval[] {
  const rows = db.prepare(
    "SELECT * FROM approvals WHERE ref_id = ? ORDER BY created_at DESC",
  ).all(refId);
  return (rows as unknown as RawApproval[]).map(fromRow);
}

/**
 * Expire les approvals ENCORE OUVERTES d'un job. Renvoie les identifiants
 * effectivement expirés.
 *
 * Appelée quand un job part en quarantaine : sans ça, l'approval restait
 * `pending` avec son clavier inline vivant côté Telegram, et un clic ultérieur
 * la brûlait définitivement en `approved` sans que rien ne soit appliqué.
 * `decideApproval` filtrant sur `status='pending'`, expirer suffit à rendre le
 * vieux bouton inopérant — et le handler le dit désormais explicitement.
 *
 * Les approvals déjà décidées ne sont PAS réécrites : on ne réécrit pas une
 * décision humaine passée.
 */
export function expireOpenApprovalsForRef(refId: string, reason: string): string[] {
  const open = listApprovalsForRef(refId).filter(function isPending(approval) {
    return approval.status === "pending";
  });
  const expired: string[] = [];
  for (const approval of open) {
    const res = db.prepare(
      "UPDATE approvals SET status = 'expired', decided_by = ?, decided_at = ? " +
        "WHERE id = ? AND status = 'pending'",
    ).run(`system:${reason}`, now(), approval.id);
    if (Number(res.changes ?? 0) === 1) expired.push(approval.id);
  }
  if (expired.length > 0) {
    insertAuditEvent("approval.expired_for_ref", `system:${reason}`, {
      ref_id: refId,
      reason,
      approval_ids: expired,
    });
    toValidateChanged();
  }
  return expired;
}

/** ID court lisible dans l'UI Telegram (8 chars base64url, 48 bits CSPRNG). */
function shortId(): string {
  // SECURITY (audit Gemini P2 nuit 22-mai) : avant on faisait
  // `randomUUID().replace(/-/g,"").slice(0,10)` = 10 hex chars = 40 bits
  // seulement (UUID v4 a 122 bits aléatoires mais on n'en garde que 40
  // dans les 10 premiers hex), alors que le commentaire annonçait 48.
  // randomBytes(6).base64url donne vraiment 48 bits CSPRNG (8 chars sans
  // padding, URL-safe).
  return randomBytes(6).toString("base64url");
}
