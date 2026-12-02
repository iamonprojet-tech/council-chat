// PR-OMEGA PR-1 v0.86.0 — Human-in-the-loop confirmations.
//
// State machine pour actions nécessitant validation humaine (monetary,
// irreversible). Args signés via HMAC-SHA256(masterKey, JSON(args)) pour
// empêcher tampering entre demande et confirmation. TTL 15min.

import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import {
  beginAuditJsonlBuffering,
  db,
  discardAuditJsonlBuffer,
  flushAuditJsonlBuffer,
  insertAuditEvent,
} from "../../db.ts";
import { getGatewayMasterKey } from "./credentials.ts";
import { reasonFingerprint } from "../../audit_goal.ts";
import { pushTrigger } from "../../push/triggers.ts";
import { sha256Canonical } from "../../continuity/canonical.ts";
import { emitLive } from "../../live.ts";

const TTL_MS = 15 * 60 * 1000;

// "used" = confirm approuvé PUIS consommé par un invoke réussi → terminal, non
// rejouable (fix audit : avant, /api/tools/invoke ne consommait pas le confirm,
// donc le même confirm_id rejouait l'action high-risk indéfiniment).
export type ConfirmStatus = "pending" | "approved" | "denied" | "expired" | "used";

export interface PendingConfirm {
  id: string;
  user_id: string;
  tool_id: string;
  args_json: string;
  args_signature: string;
  /** S.1 — HMAC outil compris (`""` : confirmation antérieure, non réémissible). */
  tool_signature?: string;
  server?: string;
  conversationId?: string;
  risk_level: "low" | "medium" | "high";
  reason: string;
  estimated_cost: string | null;
  status: ConfirmStatus;
  created_at: string;
  decided_at: string | null;
  expires_at: string;
}

/**
 * Capacité éphémère, non sérialisable et utilisable une seule fois entre la
 * consommation SQL d'une approbation et la frontière d'effet interne.
 * L'objet ne peut être émis que par ce module (marque WeakSet privée).
 */
export interface ApprovedDispatchReceipt {
  readonly confirm_id: string;
  readonly user_id: string;
  readonly tool_id: string;
  readonly args_signature: string;
  readonly server?: string;
  readonly conversationId?: string;
}

let issuedDispatchReceipts = new WeakSet<object>();
let spentDispatchReceipts = new WeakSet<object>();

export interface ConfirmContext {
  args: Record<string, unknown>;
  server?: string;
  conversationId?: string;
}

interface ArgsEnvelope {
  args: Record<string, unknown>;
  sig: string;
  /** S.1 — HMAC liant aussi l'outil ; absente sur les confirmations antérieures. */
  tool_sig?: string;
  server?: string;
  conversationId?: string;
}

/** JSON canonique : l'ordre d'insertion des clés ne change jamais le HMAC. */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(",")}}`;
}

function confirmPayload(input: ConfirmContext): string {
  return canonicalJson({
    args: input.args,
    server: input.server ?? "",
    conversationId: input.conversationId ?? "",
  });
}

function signConfirmContext(input: ConfirmContext): string {
  // Clé via le résolveur canonique (env-first, prod refuse le fallback DB) —
  // partagé avec le chiffrement des credentials (audit Codex HIGH-2). Plus de
  // lecture settings-d'abord locale qui laissait une clé DB primer sur l'env.
  const h = createHmac("sha256", getGatewayMasterKey());
  h.update(confirmPayload(input));
  return h.digest("hex");
}

/** Compatibilité du format contextuel transitoire émis avant la canonicalisation. */
function signLegacyConfirmContext(input: ConfirmContext): string {
  const h = createHmac("sha256", getGatewayMasterKey());
  h.update(JSON.stringify({
    args: input.args,
    server: input.server ?? "",
    conversationId: input.conversationId ?? "",
  }));
  return h.digest("hex");
}

function signaturesEqual(expected: string, signature: string): boolean {
  if (expected.length !== signature.length) return false;
  try {
    return timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(signature, "hex"));
  } catch {
    return false;
  }
}

/**
 * S.1 — HMAC de l'action complète, outil compris (la signature historique ne
 * couvre pas `tool_id`). Clé `kind` en plus : jamais égale à une signature de contexte.
 */
function signToolBinding(tool_id: string, input: ConfirmContext): string {
  const h = createHmac("sha256", getGatewayMasterKey());
  h.update(canonicalJson({
    kind: "confirm.tool.v1", tool_id, args: input.args,
    server: input.server ?? "", conversationId: input.conversationId ?? "",
  }));
  return h.digest("hex");
}

export function verifyConfirmContext(input: ConfirmContext, signature: string): boolean {
  if (signaturesEqual(signConfirmContext(input), signature)) return true;
  return signaturesEqual(signLegacyConfirmContext(input), signature);
}

export function verifyArgsSignature(
  args: Record<string, unknown>,
  signature: string,
): boolean {
  return verifyConfirmContext({ args }, signature);
}

export interface CreateConfirmInput {
  user_id: string;
  tool_id: string;
  args: Record<string, unknown>;
  risk_level: "low" | "medium" | "high";
  reason: string;
  estimated_cost?: string;
  server?: string;
  conversationId?: string;
}

export function createPendingConfirm(input: CreateConfirmInput, notify = true): PendingConfirm {
  const id = randomUUID();
  const now = new Date();
  const expires = new Date(now.getTime() + TTL_MS);
  const args_signature = signConfirmContext({
    args: input.args,
    server: input.server,
    conversationId: input.conversationId,
  });
  const tool_signature = signToolBinding(input.tool_id, input);
  const envelope: ArgsEnvelope = {
    args: input.args,
    sig: args_signature,
    tool_sig: tool_signature,
  };
  if (input.server) envelope.server = input.server;
  if (input.conversationId) envelope.conversationId = input.conversationId;
  db.prepare(
    `INSERT INTO tools_pending_confirm
       (id, user_id, tool_id, args_json, risk_level, reason, estimated_cost, status, created_at, decided_at, expires_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    input.user_id,
    input.tool_id,
    JSON.stringify(envelope),
    input.risk_level,
    input.reason,
    input.estimated_cost ?? null,
    "pending",
    now.toISOString(),
    null,
    expires.toISOString(),
  );
  // BOBY-AUDIT-0002 : `reason` est un texte LIBRE fourni par l'appelant. La
  // chaîne d'audit étant append-only et ancrée WORM, on n'y écrit que son
  // empreinte. Le motif complet reste lisible dans `mcp_confirms` (stockage
  // métier), qui est la source pour l'interface de confirmation.
  insertAuditEvent("mcp.tool.confirm.request", "mcp.gateway", {
    confirm_id: id,
    user_id: input.user_id,
    tool_id: input.tool_id,
    risk_level: input.risk_level,
    ...reasonFingerprint(input.reason),
  });
  // Spec 003 — confirmation humaine demandée (checkpoint workflow, plan moteur, outil à risque).
  if (notify) pushTrigger({ title: "Confirmation demandée", body: input.reason, tag: `confirm-${id}` });
  return {
    id,
    user_id: input.user_id,
    tool_id: input.tool_id,
    args_json: JSON.stringify(input.args),
    args_signature,
    tool_signature,
    server: input.server,
    conversationId: input.conversationId,
    risk_level: input.risk_level,
    reason: input.reason,
    estimated_cost: input.estimated_cost ?? null,
    status: "pending",
    created_at: now.toISOString(),
    decided_at: null,
    expires_at: expires.toISOString(),
  };
}

export function getPendingConfirm(id: string): PendingConfirm | null {
  return pendingSnapshot(id)?.confirm ?? null;
}

function pendingSnapshot(id: string): { confirm: PendingConfirm; envelope: string } | null {
  const row = db
    .prepare("SELECT *, strftime('%Y-%m-%dT%H:%M:%fZ',expires_at) AS utc_expires_at FROM tools_pending_confirm WHERE id=?")
    .get(id) as
      | {
          id: string;
          user_id: string;
          tool_id: string;
          args_json: string;
          risk_level: string;
          reason: string;
          estimated_cost: string | null;
          status: string;
          created_at: string;
          decided_at: string | null;
          expires_at: string;
          utc_expires_at: string | null;
        }
      | undefined;
  if (!row) return null;

  let args_json = "{}";
  let args_signature = "";
  let tool_signature = "";
  let server: string | undefined;
  let conversationId: string | undefined;
  try {
    const env = JSON.parse(row.args_json) as ArgsEnvelope;
    if (env.args && typeof env.args === "object" && !Array.isArray(env.args)) {
      args_json = JSON.stringify(env.args);
      if (env.tool_sig === undefined || typeof env.tool_sig === "string" && env.tool_sig.length > 0) {
        args_signature = typeof env.sig === "string" ? env.sig : "";
        tool_signature = env.tool_sig ?? "";
      }
    }
    if (typeof env.server === "string" && env.server.length > 0) server = env.server;
    if (typeof env.conversationId === "string" && env.conversationId.length > 0) {
      conversationId = env.conversationId;
    }
  } catch {
    /* corrupted row */
  }

  let status = row.status as ConfirmStatus;
  if ((status === "pending" || status === "approved") && (!row.utc_expires_at || Date.parse(row.utc_expires_at) < Date.now())) {
    const expiredAt = new Date().toISOString();
    const expired = db.prepare(
      "UPDATE tools_pending_confirm SET status=?, decided_at=? WHERE id=? AND status=?",
    ).run("expired", expiredAt, id, status);
    if (expired.changes > 0) {
      insertAuditEvent("mcp.tool.confirm.expire", "mcp.gateway", {
        confirm_id: id,
        user_id: row.user_id,
        tool_id: row.tool_id,
        previous_status: status,
      });
      status = "expired";
    } else {
      const latest = db.prepare("SELECT status FROM tools_pending_confirm WHERE id=?")
        .get(id) as { status?: ConfirmStatus } | undefined;
      status = latest?.status ?? "expired";
    }
  }

  const risk_level: "low" | "medium" | "high" =
    row.risk_level === "high" || row.risk_level === "medium"
      ? (row.risk_level as "high" | "medium")
      : "low";

  const confirm: PendingConfirm = {
    id: row.id,
    user_id: row.user_id,
    tool_id: row.tool_id,
    args_json,
    args_signature,
    tool_signature,
    server,
    conversationId,
    risk_level,
    reason: row.reason,
    estimated_cost: row.estimated_cost,
    status,
    created_at: row.created_at,
    decided_at: row.decided_at,
    expires_at: row.utc_expires_at ?? row.expires_at,
  };
  return { confirm, envelope: row.args_json };
}

/**
 * Empreinte de l'action montrée à l'humain (outil, arguments, serveur) : un
 * accord la renvoie pour prouver qu'il porte sur cette action exacte.
 */
export function confirmActionSha256(c: PendingConfirm): string {
  return sha256Canonical({ tool_id: c.tool_id, args: JSON.parse(c.args_json) as unknown, server: c.server ?? null });
}

/** Une empreinte publiable exige des arguments authentifiés, y compris au format historique. */
export function verifiedConfirmActionSha256(c: PendingConfirm): string | null {
  if (!c.args_signature) return null;
  try {
    const args: unknown = JSON.parse(c.args_json);
    if (typeof args !== "object" || args === null || Array.isArray(args)) return null;
    const context = { args: args as Record<string, unknown>, server: c.server, conversationId: c.conversationId };
    if (!verifyConfirmContext(context, c.args_signature)) return null;
    if (c.tool_signature && !signaturesEqual(signToolBinding(c.tool_id, context), c.tool_signature)) return null;
    return confirmActionSha256(c);
  } catch {
    // Une lecture illisible ou un coffre indisponible laisse le refus accessible.
    return null;
  }
}

export function decideConfirm(
  id: string,
  user_id: string,
  decision: "approved" | "denied",
  expectedActionSha256?: string,
): { ok: boolean; error?: string; final: ConfirmStatus } {
  const snapshot = pendingSnapshot(id);
  if (!snapshot) return { ok: false, error: "confirm not found", final: "expired" };
  const current = snapshot.confirm;
  if (current.user_id !== user_id) {
    return { ok: false, error: "user mismatch", final: current.status };
  }
  if (current.status !== "pending") {
    return { ok: false, error: `already ${current.status}`, final: current.status };
  }
  if (decision === "approved" || expectedActionSha256 !== undefined) {
    const hash = verifiedConfirmActionSha256(current);
    if (!hash || (expectedActionSha256 !== undefined && expectedActionSha256 !== hash)) {
      return { ok: false, error: "Action modifiée ou signature non vérifiable", final: current.status };
    }
  }
  const now = new Date().toISOString();
  // L1.2 (frontier P1.x) hardening — décision ATOMIQUE : la transition n'a lieu
  // que si la ligne est ENCORE `pending` au moment de l'UPDATE (`WHERE
  // status='pending'`). Ferme le TOCTOU entre le check ci-dessus et l'écriture :
  // deux approve concurrents (double-clic / 2 onglets) ne peuvent plus passer
  // tous les deux → un seul gagne, l'autre obtient changes=0. Protège les 3
  // appelants (agentic/run approve, workflows/:id/approve, tools/confirm) contre
  // un double-dispatch d'un outil confirmé (invariant Bibi-autorisateur). Même
  // pattern que decidePatchProposal (db.ts).
  const res = db.prepare(
    `UPDATE tools_pending_confirm SET status=?, decided_at=?
     WHERE id=? AND status='pending' AND user_id=? AND tool_id=? AND args_json=? AND julianday(expires_at)>=julianday(?)`,
  ).run(decision, now, id, user_id, current.tool_id, snapshot.envelope, now);
  if (res.changes === 0) {
    const latest = getPendingConfirm(id);
    if (latest?.status === "pending") return { ok: false, error: "Action modifiée depuis sa lecture", final: latest.status };
    return { ok: false, error: `already ${latest?.status ?? "decided"}`, final: latest?.status ?? "expired" };
  }
  const auditKind =
    decision === "approved" ? "mcp.tool.confirm.allow" : "mcp.tool.confirm.deny";
  insertAuditEvent(auditKind, "mcp.gateway", {
    confirm_id: id,
    user_id,
    tool_id: current.tool_id,
    risk_level: current.risk_level,
  });
  // Temps réel : la confirmation quitte « À valider » avant même la reprise de son run ou workflow.
  emitLive({ type: "to_validate.changed" });
  return { ok: true, final: decision };
}

/**
 * Révoque une validation encore utilisable (pending OU approved non consommée)
 * quand la tâche qui l'attendait est arrêtée : sinon un accord déjà donné
 * resterait consommable (/api/tools/invoke) après le compte rendu d'arrêt.
 * Atomique : une validation consommée entre-temps (`used`) n'est pas touchée.
 */
export function revokeConfirm(id: string, user_id: string): boolean {
  const current = getPendingConfirm(id);
  const res = db.prepare(
    "UPDATE tools_pending_confirm SET status='denied', decided_at=? WHERE id=? AND user_id=? AND status IN ('pending','approved')",
  ).run(new Date().toISOString(), id, user_id);
  if (res.changes === 0) return false;
  insertAuditEvent("mcp.tool.confirm.deny", "mcp.gateway", {
    confirm_id: id,
    user_id,
    tool_id: current?.tool_id ?? null,
    risk_level: current?.risk_level ?? null,
    revoked_from: current?.status ?? null,
  });
  return true;
}

/** S.1 — expirée ET signée outil compris (signature vérifiée) : la réémission peut aboutir. */
export function isConfirmReissuable(c: PendingConfirm | null): boolean {
  if (!c || c.status !== "expired") return false;
  let args: Record<string, unknown>;
  try { args = JSON.parse(c.args_json) as Record<string, unknown>; } catch { return false; }
  const expected = signToolBinding(c.tool_id, { args, server: c.server, conversationId: c.conversationId });
  return signaturesEqual(expected, c.tool_signature ?? "");
}

export type ReissueResult =
  | { ok: true; confirm: PendingConfirm }
  | { ok: false; code: "CONFIRM_NOT_EXPIRED" | "CONFIRM_CLOSED" | "CONFIRM_INVALID" | "CONFIRM_STALE"; error: string };

/**
 * S.1 — réémet à l'identique (outil, arguments signés, serveur, conversation)
 * une confirmation EXPIRÉE, sous un nouvel identifiant, comme
 * `reissueExpiredPlanConfirm` pour les plans. N'approuve rien : la nouvelle est
 * `pending` et l'ancienne reste expirée. `bind` rattache la nouvelle à sa tâche
 * dans la même transaction ; `false` (la tâche n'attend plus l'ancienne) annule tout.
 */
export function reissueExpiredConfirm(
  id: string,
  user_id: string,
  tool_id: string | null,
  bind: (fresh: PendingConfirm) => boolean,
): ReissueResult {
  beginAuditJsonlBuffering();
  let committed = false;
  try {
    db.exec("BEGIN IMMEDIATE");
    const fail = (code: Extract<ReissueResult, { ok: false }>["code"], error: string): ReissueResult => {
      db.exec("ROLLBACK");
      return { ok: false, code, error };
    };
    const previous = getPendingConfirm(id);
    if (!previous || previous.user_id !== user_id || previous.tool_id !== tool_id) {
      return fail("CONFIRM_INVALID", "Confirmation introuvable ou sans rapport avec cette tâche.");
    }
    if (previous.status === "pending") {
      return fail("CONFIRM_NOT_EXPIRED", "Cette confirmation est encore valable : décidez-la directement.");
    }
    // Seule l'expiration se rattrape : un refus ou un usage ne s'efface pas. Un
    // accord échu sans avoir été consommé n'a rien fait partir : il est reposé,
    // et un nouvel accord explicite reste exigé.
    if (previous.status !== "expired") {
      return fail("CONFIRM_CLOSED", `Cette action a déjà été traitée (${previous.status}).`);
    }
    // Une ligne réécrite en base (outil compris) ne doit pas devenir approuvable par la réémission.
    if (!isConfirmReissuable(previous)) {
      return fail("CONFIRM_INVALID", "Signature invalide sur l'action : réémission refusée.");
    }
    const context = {
      args: JSON.parse(previous.args_json) as Record<string, unknown>,
      server: previous.server, conversationId: previous.conversationId,
    };
    const fresh = createPendingConfirm({
      user_id, tool_id: previous.tool_id, ...context, risk_level: previous.risk_level,
      reason: previous.reason, estimated_cost: previous.estimated_cost ?? undefined,
    }, false);
    if (!bind(fresh)) return fail("CONFIRM_STALE", "La tâche n'attend plus cette confirmation : relisez-la.");
    insertAuditEvent("mcp.tool.confirm.reissue", "mcp.gateway", {
      previous_confirm_id: id, confirm_id: fresh.id, user_id, tool_id: fresh.tool_id,
      action_sha256: confirmActionSha256(fresh),
    });
    db.exec("COMMIT");
    committed = true;
    flushAuditJsonlBuffer();
    // Notifiée seulement une fois rattachée : une transaction annulée ne sonne pas.
    pushTrigger({ title: "Confirmation demandée", body: fresh.reason, tag: `confirm-${fresh.id}` });
    return { ok: true, confirm: fresh };
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch { /* transaction déjà fermée */ }
    throw error;
  } finally {
    if (!committed) discardAuditJsonlBuffer();
  }
}

/**
 * CONSOMME atomiquement un confirm approuvé (transition approved → used) au
 * moment où /api/tools/invoke s'en sert (fix audit replay). Single-use : seul le
 * 1er invoke gagne (UPDATE ... WHERE status='approved'), tout rejeu obtient
 * changes=0 → refus. Doit être appelé APRÈS la vérif user/tool/args-signature,
 * AVANT le dispatch. Échec ⇒ ne pas dispatcher (fail-closed).
 */
export function consumeApprovedConfirm(
  id: string,
  user_id: string,
): { ok: boolean; error?: string; receipt?: ApprovedDispatchReceipt } {
  const current = getPendingConfirm(id);
  if (!current || current.user_id !== user_id || current.status !== "approved") {
    return {
      ok: false,
      error: `confirm non consommable (status=${current?.status ?? "introuvable"})`,
    };
  }
  const now = new Date().toISOString();
  const res = db
    .prepare(
      "UPDATE tools_pending_confirm SET status='used' WHERE id=? AND user_id=? AND status='approved' AND julianday(expires_at)>=julianday(?)",
    )
    .run(id, user_id, now);
  if (res.changes === 0) {
    const latest = getPendingConfirm(id);
    return { ok: false, error: `confirm non consommable (status=${latest?.status ?? "introuvable"})` };
  }
  const receipt: ApprovedDispatchReceipt = Object.freeze({
    confirm_id: current.id,
    user_id: current.user_id,
    tool_id: current.tool_id,
    args_signature: current.args_signature,
    server: current.server,
    conversationId: current.conversationId,
  });
  issuedDispatchReceipts.add(receipt);
  insertAuditEvent("mcp.tool.confirm.consume", "mcp.gateway", { confirm_id: id, user_id });
  return { ok: true, receipt };
}

/**
 * Brûle la capacité éphémère et vérifie qu'elle est liée à l'appel exact.
 * Toute tentative, même invalide, rend l'objet inutilisable afin d'éviter un
 * oracle de validation ou un second effet dans le même processus.
 */
export function useApprovedDispatchReceipt(
  receipt: ApprovedDispatchReceipt | undefined,
  input: {
    user_id: string;
    tool_id: string;
    args: Record<string, unknown>;
    server: string;
    conversationId: string;
  },
): boolean {
  if (!receipt || !issuedDispatchReceipts.has(receipt) || spentDispatchReceipts.has(receipt)) {
    return false;
  }
  spentDispatchReceipts.add(receipt);
  if (
    receipt.user_id !== input.user_id
    || receipt.tool_id !== input.tool_id
    || receipt.server !== input.server
    || receipt.conversationId !== input.conversationId
  ) {
    return false;
  }
  return verifyConfirmContext({
    args: input.args,
    server: input.server,
    conversationId: input.conversationId,
  }, receipt.args_signature);
}

export function listPendingForUser(user_id: string): PendingConfirm[] {
  const rows = db
    .prepare(
      "SELECT id FROM tools_pending_confirm WHERE user_id=? AND status='pending' ORDER BY created_at DESC",
    )
    .all(user_id) as { id: string }[];
  return rows
    .map((r) => getPendingConfirm(r.id))
    .filter((r): r is PendingConfirm => r !== null);
}

export function _resetForTest(): void {
  issuedDispatchReceipts = new WeakSet<object>();
  spentDispatchReceipts = new WeakSet<object>();
  db.exec(`DELETE FROM tools_pending_confirm
    WHERE id NOT IN (
      SELECT activation_confirm_id FROM continuity_contracts
      WHERE activation_confirm_id IS NOT NULL
      UNION
      SELECT confirmation_id FROM continuity_memory_qualifications
    )`);
}
