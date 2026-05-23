// PR74 — Audit log MCP gateway, hash-chained via insertAuditEvent existant.
//
// insertAuditEvent() (cf. src/server/db.ts) :
//   - écrit en SQLite avec prev_event_id chaîné (le dernier event de la table)
//   - miroir append-only sur data/audit.jsonl
//   - redaction systématique via redactDeep()
//
// On capitalise dessus, on ne réinvente pas la roue. La hash-chain est
// déjà garantie par le schéma DB existant ; on apporte juste les kinds
// "mcp.tool.call.{request,allow,deny,complete,error}" et le payload
// structuré.

import { insertAuditEvent } from "../../db.ts";
import type { ToolCallRequest, SafetyDecision } from "./types.ts";

export interface AuditRequestPayload {
  server: string;
  tool: string;
  args_hash: string;
  conversation_id: string;
  args_keys: string[];
}

export interface AuditDecisionPayload {
  server: string;
  tool: string;
  conversation_id: string;
  allow: boolean;
  reason: string;
  severity?: SafetyDecision["severity"];
}

export interface AuditCompletePayload {
  server: string;
  tool: string;
  conversation_id: string;
  ok: boolean;
  latency_ms: number;
  error?: string;
}

/** Hash simple (FNV-1a) des args pour traçage non-réversible. */
export function hashArgs(args: Record<string, unknown>): string {
  const s = (() => {
    try { return JSON.stringify(args); } catch { return String(args); }
  })();
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = (h * 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export function auditRequest(req: ToolCallRequest): void {
  const payload: AuditRequestPayload = {
    server: req.server,
    tool: req.tool,
    args_hash: hashArgs(req.args),
    conversation_id: req.conversationId,
    args_keys: Object.keys(req.args).sort(),
  };
  insertAuditEvent("mcp.tool.call.request", "mcp.gateway", payload as unknown as Record<string, unknown>);
}

export function auditDecision(req: ToolCallRequest, decision: SafetyDecision): void {
  const payload: AuditDecisionPayload = {
    server: req.server,
    tool: req.tool,
    conversation_id: req.conversationId,
    allow: decision.allow,
    reason: decision.reason,
    severity: decision.severity,
  };
  const kind = decision.allow ? "mcp.tool.call.allow" : "mcp.tool.call.deny";
  insertAuditEvent(kind, "mcp.gateway", payload as unknown as Record<string, unknown>);
}

export function auditComplete(req: ToolCallRequest, result: { ok: boolean; error?: string }, latencyMs: number): void {
  const payload: AuditCompletePayload = {
    server: req.server,
    tool: req.tool,
    conversation_id: req.conversationId,
    ok: result.ok,
    latency_ms: latencyMs,
    error: result.error,
  };
  const kind = result.ok ? "mcp.tool.call.complete" : "mcp.tool.call.error";
  insertAuditEvent(kind, "mcp.gateway", payload as unknown as Record<string, unknown>);
}
