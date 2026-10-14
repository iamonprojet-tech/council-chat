// Gate d'approbation humaine unique : /api/tools/invoke et /api/mcp/gateway/call.
// policyVerdict.allow est évalué EN PREMIER. Aucune exception externe.
// Aucun proceed, create ou consume si la policy refuse.

import { getEntry } from "./tools_registry.ts";
import { policyVerdict } from "./policy.ts";
import {
  consumeApprovedConfirm,
  createPendingConfirm,
  getPendingConfirm,
  verifyConfirmContext,
} from "./human_confirm.ts";
import { externalWriteRefusal } from "../../broker/last_point.ts";

export type ConfirmGateHalt = {
  kind: "halt";
  status: number;
  body: Record<string, unknown>;
};

export type ConfirmGateResult = { kind: "proceed" } | ConfirmGateHalt;

export function isExternalMcpRef(tool_id: string, server?: string): boolean {
  if (typeof server === "string" && server.startsWith("mcp:")) return true;
  return tool_id.startsWith("mcp:");
}

export function toolRequiresHumanConfirm(tool_id: string, server?: string): boolean {
  if (isExternalMcpRef(tool_id, server)) return true;
  const entry = getEntry(tool_id);
  if (!entry) return true;
  return entry.requires_confirm === true
    || entry.capabilities.some((capability) =>
      capability === "external_write"
      || capability === "monetary"
      || capability === "irreversible");
}

function policyDenied(policy: { allow: boolean; reason: string; requires_confirm: boolean }): ConfirmGateHalt {
  return {
    kind: "halt",
    status: 403,
    body: { ok: false, error: `policy: ${policy.reason}`, requires_confirm: policy.requires_confirm },
  };
}

export function enforceToolConfirmGate(input: {
  user_id: string;
  agent_id?: string;
  tool_id: string;
  server?: string;
  conversationId?: string;
  args: Record<string, unknown>;
  confirm_id?: string;
}): ConfirmGateResult {
  const policy = policyVerdict(
    { user_id: input.user_id, agent_id: input.agent_id ?? "human" },
    input.tool_id,
  );
  if (!policy.allow) return policyDenied(policy);

  // `policyVerdict` ci-dessus porte déjà la frontière « visible ET appelable » :
  // une entrée absente ou non installée n'a pas pu franchir ce point.
  const entry = getEntry(input.tool_id)!;
  // Spec 025 §5.4 : écriture directe hors courtier refusée avant toute création ou consommation de confirmation.
  const lastPoint = externalWriteRefusal(input.server ?? entry.server_id, input.tool_id, "tools.confirm_gate");
  if (lastPoint) return { kind: "halt", status: 403, body: { ok: false, error: lastPoint } };

  const mustConfirm = toolRequiresHumanConfirm(input.tool_id, input.server) || policy.requires_confirm;
  if (!mustConfirm) return { kind: "proceed" };

  if (!input.server || !input.conversationId) {
    return {
      kind: "halt",
      status: 403,
      body: { ok: false, error: "confirm context (server, conversationId) requis" },
    };
  }

  if (!input.confirm_id) {
    const pending = createPendingConfirm({
      user_id: input.user_id,
      tool_id: input.tool_id,
      args: input.args,
      server: input.server,
      conversationId: input.conversationId,
      risk_level: entry.risk_level,
      reason: isExternalMcpRef(input.tool_id, input.server)
        ? "outil MCP externe : confirmation humaine obligatoire"
        : entry.capabilities.includes("monetary")
          ? "monetary action (cost/billing impact)"
          : entry.capabilities.includes("irreversible")
            ? "irreversible action"
            : "high risk tool",
    });
    return {
      kind: "halt",
      status: 202,
      body: {
        ok: false,
        requires_confirm: true,
        confirm_id: pending.id,
        expires_at: pending.expires_at,
        risk_level: pending.risk_level,
        reason: pending.reason,
      },
    };
  }

  const confirm = getPendingConfirm(input.confirm_id);
  if (!confirm) {
    return { kind: "halt", status: 404, body: { ok: false, error: "confirm_id not found" } };
  }
  if (confirm.tool_id !== input.tool_id || confirm.user_id !== input.user_id) {
    return { kind: "halt", status: 403, body: { ok: false, error: "confirm_id mismatch" } };
  }
  if (!confirm.server || !confirm.conversationId) {
    return {
      kind: "halt",
      status: 403,
      body: {
        ok: false,
        error: "ancienne confirmation sans contexte : demande une nouvelle confirmation",
        requires_confirm: true,
      },
    };
  }
  let confirmServer = confirm.server;
  if (confirmServer === undefined || confirmServer === null) confirmServer = "";
  let confirmConversation = confirm.conversationId;
  if (confirmConversation === undefined || confirmConversation === null) confirmConversation = "";
  if (confirmServer !== input.server || confirmConversation !== input.conversationId) {
    return { kind: "halt", status: 403, body: { ok: false, error: "confirm context mismatch" } };
  }
  if (confirm.status !== "approved") {
    return { kind: "halt", status: 403, body: { ok: false, error: `confirm status=${confirm.status}` } };
  }
  if (!verifyConfirmContext({
    args: input.args,
    server: input.server,
    conversationId: input.conversationId,
  }, confirm.args_signature)) {
    return { kind: "halt", status: 403, body: { ok: false, error: "args mismatch with original confirm" } };
  }
  const consumed = consumeApprovedConfirm(input.confirm_id, input.user_id);
  if (!consumed.ok) {
    return { kind: "halt", status: 403, body: { ok: false, error: consumed.error } };
  }
  return { kind: "proceed" };
}
