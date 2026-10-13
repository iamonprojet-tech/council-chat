// PR-OMEGA PR-1 v0.86.0 — Human-in-the-loop confirmations.
//
// State machine pour actions nécessitant validation humaine (monetary,
// irreversible). Args signés via HMAC-SHA256(masterKey, JSON(args)) pour
// empêcher tampering entre demande et confirmation. TTL 15min.

import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { db, insertAuditEvent } from "../../db.ts";
import { getGatewayMasterKey } from "./credentials.ts";
import { pushTrigger } from "../../push/triggers.ts";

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
  risk_level: "low" | "medium" | "high";
  reason: string;
  estimated_cost: string | null;
  status: ConfirmStatus;
  created_at: string;
  decided_at: string | null;
  expires_at: string;
}

interface ArgsEnvelope {
  args: Record<string, unknown>;
  sig: string;
}

function signArgs(args: Record<string, unknown>): string {
  const payload = JSON.stringify(args);
  // Clé via le résolveur canonique (env-first, prod refuse le fallback DB) —
  // partagé avec le chiffrement des credentials (audit Codex HIGH-2). Plus de
  // lecture settings-d'abord locale qui laissait une clé DB primer sur l'env.
  const h = createHmac("sha256", getGatewayMasterKey());
  h.update(payload);
  return h.digest("hex");
}

export function verifyArgsSignature(
  args: Record<string, unknown>,
  signature: string,
): boolean {
  const expected = signArgs(args);
  if (expected.length !== signature.length) return false;
  try {
    return timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(signature, "hex"));
  } catch {
    return false;
  }
}

export interface CreateConfirmInput {
  user_id: string;
  tool_id: string;
  args: Record<string, unknown>;
  risk_level: "low" | "medium" | "high";
  reason: string;
  estimated_cost?: string;
}

export function createPendingConfirm(input: CreateConfirmInput): PendingConfirm {
  const id = randomUUID();
  const now = new Date();
  const expires = new Date(now.getTime() + TTL_MS);
  const args_signature = signArgs(input.args);
  db.prepare(
    `INSERT INTO tools_pending_confirm
       (id, user_id, tool_id, args_json, risk_level, reason, estimated_cost, status, created_at, decided_at, expires_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    input.user_id,
    input.tool_id,
    JSON.stringify({ args: input.args, sig: args_signature } satisfies ArgsEnvelope),
    input.risk_level,
    input.reason,
    input.estimated_cost ?? null,
    "pending",
    now.toISOString(),
    null,
    expires.toISOString(),
  );
  insertAuditEvent("mcp.tool.confirm.request", "mcp.gateway", {
    confirm_id: id,
    user_id: input.user_id,
    tool_id: input.tool_id,
    risk_level: input.risk_level,
    reason: input.reason,
  });
  // Spec 003 — confirmation humaine demandée (checkpoint workflow, plan moteur, outil à risque).
  pushTrigger({ title: "Confirmation demandée", body: input.reason, tag: `confirm-${id}` });
  return {
    id,
    user_id: input.user_id,
    tool_id: input.tool_id,
    args_json: JSON.stringify(input.args),
    args_signature,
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
  const row = db
    .prepare("SELECT * FROM tools_pending_confirm WHERE id=?")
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
        }
      | undefined;
  if (!row) return null;

  let args_json = "{}";
  let args_signature = "";
  try {
    const env = JSON.parse(row.args_json) as ArgsEnvelope;
    args_json = JSON.stringify(env.args ?? {});
    args_signature = typeof env.sig === "string" ? env.sig : "";
  } catch {
    /* corrupted row */
  }

  let status = row.status as ConfirmStatus;
  if (status === "pending" && Date.parse(row.expires_at) < Date.now()) {
    db.prepare(
      "UPDATE tools_pending_confirm SET status=?, decided_at=? WHERE id=?",
    ).run("expired", new Date().toISOString(), id);
    status = "expired";
  }

  const risk_level: "low" | "medium" | "high" =
    row.risk_level === "high" || row.risk_level === "medium"
      ? (row.risk_level as "high" | "medium")
      : "low";

  return {
    id: row.id,
    user_id: row.user_id,
    tool_id: row.tool_id,
    args_json,
    args_signature,
    risk_level,
    reason: row.reason,
    estimated_cost: row.estimated_cost,
    status,
    created_at: row.created_at,
    decided_at: row.decided_at,
    expires_at: row.expires_at,
  };
}

export function decideConfirm(
  id: string,
  user_id: string,
  decision: "approved" | "denied",
): { ok: boolean; error?: string; final: ConfirmStatus } {
  const current = getPendingConfirm(id);
  if (!current) return { ok: false, error: "confirm not found", final: "expired" };
  if (current.user_id !== user_id) {
    return { ok: false, error: "user mismatch", final: current.status };
  }
  if (current.status !== "pending") {
    return { ok: false, error: `already ${current.status}`, final: current.status };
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
    "UPDATE tools_pending_confirm SET status=?, decided_at=? WHERE id=? AND status='pending'",
  ).run(decision, now, id);
  if (res.changes === 0) {
    const latest = getPendingConfirm(id);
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
  return { ok: true, final: decision };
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
): { ok: boolean; error?: string } {
  const res = db
    .prepare(
      "UPDATE tools_pending_confirm SET status='used' WHERE id=? AND user_id=? AND status='approved'",
    )
    .run(id, user_id);
  if (res.changes === 0) {
    const latest = getPendingConfirm(id);
    return { ok: false, error: `confirm non consommable (status=${latest?.status ?? "introuvable"})` };
  }
  insertAuditEvent("mcp.tool.confirm.consume", "mcp.gateway", { confirm_id: id, user_id });
  return { ok: true };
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
  db.exec("DELETE FROM tools_pending_confirm");
}
